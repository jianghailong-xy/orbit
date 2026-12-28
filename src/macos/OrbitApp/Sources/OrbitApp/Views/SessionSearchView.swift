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
private func matchLabel(_ field: SessionSearchMatchField, _ l10n: OrbitL10n) -> String? {
    switch field {
    case .id:     return l10n.t(OrbitL10n.Sessions.listSearchInId)
    case .title, .recent: return nil
    case .prompt:  return l10n.t(OrbitL10n.Sessions.listSearchInPrompt)
    case .reply:   return l10n.t(OrbitL10n.Sessions.listSearchInReply)
    case .message: return l10n.t(OrbitL10n.Sessions.listSearchInMessage)
    case .branch:  return l10n.t(OrbitL10n.Sessions.listSearchInBranch)
    case .agent:   return l10n.t(OrbitL10n.Sessions.listSheetInAgent)
    case .task:    return l10n.t(OrbitL10n.Sessions.listSearchInTask)
    }
}

/// Where a hit lives, when that isn't the normal Open list — so a result the user can't find in
/// their session list explains itself instead of looking like a ghost.
private func scopeBadge(_ hit: SessionSearchHit, _ l10n: OrbitL10n) -> String? {
    switch hit.effectiveLifecycleState {
    case .open, .unknown: return nil
    case .completed: return l10n.t(OrbitL10n.Common.statusCompleted)
    case .trash: return l10n.t(OrbitL10n.Common.statusTrash)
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
    @Environment(\.l10n) private var l10n
    @Environment(\.dismiss) private var dismiss

    @State private var query = ""
    @State private var hits: [SessionSearchHit] = []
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
                        ForEach(Array(hits.enumerated()), id: \.element.id) { index, hit in
                            let rowKey = "session:\(hit.id)"
                            let highlighted = highlightedIndex == index || hoveredID == rowKey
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
                    if hits.indices.contains(idx) { proxy.scrollTo("session:\(hits[idx].id)") }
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
            TextField(l10n.t(OrbitL10n.Common.searchSessions), text: $query)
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
                .help(l10n.t(OrbitL10n.Sessions.transcriptFindClear))
                .accessibilityLabel(l10n.t(OrbitL10n.Sessions.transcriptFindClear))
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
            .help(l10n.t(OrbitL10n.Sessions.listSheetCloseHint))
            .accessibilityLabel(l10n.t(OrbitL10n.Common.close))
        }
        .padding(.leading, 20)
        .padding(.trailing, 14)
        .padding(.top, 16)
        .padding(.bottom, 12)
    }

    @ViewBuilder
    private var macSectionHeader: some View {
        if !contentSearched && !shownQuery.isEmpty {
            Label(l10n.t(OrbitL10n.Sessions.listNamesOnly),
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
        if shownQuery.isEmpty { return l10n.t(OrbitL10n.Common.shareRecent) }
        if total > hits.count { return topOfTotal }
        return l10n.t(OrbitL10n.Sessions.listSheetResults, ["count": .number(hits.count)])
    }

    private func stepSelection(_ delta: Int) -> KeyPress.Result {
        guard let next = SessionSearchSelection.step(current: highlightedIndex, delta: delta, count: hits.count) else {
            return .ignored
        }
        hoveredID = nil
        highlightedIndex = next
        return .handled
    }

    private func openHighlighted() {
        guard let idx = SessionSearchSelection.openIndex(current: highlightedIndex, count: hits.count) else { return }
        open(hits[idx])
    }
    #else
    private var iosBody: some View {
        // NavigationStack so `.searchable` has a bar to live in — without one the field never
        // renders and the palette opens with no way to type into it.
        NavigationStack {
            VStack(spacing: 0) {
                List {
                    if !hits.isEmpty {
                        Section {
                            ForEach(hits) { hit in
                                Button { open(hit) } label: { SessionSearchRow(hit: hit, query: shownQuery) }
                                    .buttonStyle(.plain)
                            }
                        }
                    }
                }
                .overlay { emptyState }
                footer
            }
            .searchable(text: $query, prompt: l10n.t(OrbitL10n.Common.searchSessions))
            .navigationTitle(l10n.t(OrbitL10n.Sessions.listSheetTitle))
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    // `.cancelAction` is what binds Esc — the placement above only decides where the
                    // button sits. Without it a sheet swallows Esc, and on hardware keyboards the
                    // search field would eat the key to clear itself instead of closing the palette.
                    Button(l10n.t(OrbitL10n.Common.done)) { dismiss() }
                        .keyboardShortcut(.cancelAction)
                }
            }
        }
    }

    private var footer: some View {
        HStack {
            if !contentSearched && !shownQuery.isEmpty {
                Label(l10n.t(OrbitL10n.Sessions.listNamesOnly),
                      systemImage: "exclamationmark.triangle")
                    .foregroundStyle(.orange)
            } else if !shownQuery.isEmpty && total > hits.count {
                Text(topOfTotal)
                    .foregroundStyle(.secondary)
            } else {
                Text(l10n.t(shownQuery.isEmpty ? OrbitL10n.Sessions.listRecentSessions
                                               : OrbitL10n.Sessions.listSheetScope))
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

    /// "Top 30 of 41 matching sessions", when the page was capped.
    private var topOfTotal: String {
        l10n.t(OrbitL10n.Sessions.listSearchTop, ["shown": .number(hits.count), "total": .number(total)])
    }

    @ViewBuilder
    private var emptyState: some View {
        if hits.isEmpty && !loading {
            ContentUnavailableView(
                l10n.t(shownQuery.isEmpty ? OrbitL10n.Sessions.listNoneYet : OrbitL10n.Sessions.listNoMatches),
                systemImage: "magnifyingglass",
                description: Text(shownQuery.isEmpty
                                  ? l10n.t(OrbitL10n.Sessions.listRecentAppearHere)
                                  : l10n.t(OrbitL10n.Sessions.listNothingMatches, ["query": .text(shownQuery)])))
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
        let res = await model.searchSessions(q)
        if Task.isCancelled { return }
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
            if !hits.contains(where: { "session:\($0.id)" == hovered }) { hoveredID = nil }
        }
        #endif
    }

    private func open(_ hit: SessionSearchHit) {
        model.route(to: .session(hit.id))
        dismiss()
    }
}

#if os(macOS)
/// One macOS palette row: leading status glyph, single-line title (+ scope badge / marks),
/// quiet trailing workspace + relative timestamp, and an optional second line only when a search
/// query matched content or a non-title field.
private struct MacSessionSearchRow: View {
    @Environment(\.l10n) private var l10n
    let hit: SessionSearchHit
    let query: String
    let highlighted: Bool

    var body: some View {
        let glyph = SessionDisplay.state(hit.displayFacts)?.localizedGlyph(l10n) ?? SessionStatusGlyph.make(runState: hit.effectiveRunState)
        let marks = SessionDisplay.marks(hit.displayFacts) ?? []
        let workspace: String? = hit.agent?.name.flatMap { $0.isEmpty ? nil : $0 }
        let time = hit.activityTimestamp.flatMap { RelativeTime.format($0) }.map(l10n.agoWords)
        let hasSnippet = hit.snippet != nil && hit.matchField != .title && hit.matchField != .recent
        let match = matchLabel(hit.matchField, l10n)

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
                    if let badge = scopeBadge(hit, l10n) {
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
                            Text("\(match):")
                                .foregroundStyle(.tertiary)
                                .fixedSize(horizontal: true, vertical: false)
                        }
                        highlightedSnippet(snippet, query: query)
                    }
                    .font(.orbitMeta)
                    .lineLimit(1)
                } else if let match {
                    Text(match)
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
    @Environment(\.l10n) private var l10n
    let hit: SessionSearchHit
    let query: String

    var body: some View {
        // The state from `phase` (`SessionDisplay`), else, from an older server, the run state's glyph.
        let glyph = SessionDisplay.state(hit.displayFacts)?.localizedGlyph(l10n) ?? SessionStatusGlyph.make(runState: hit.effectiveRunState)
        let marks = SessionDisplay.marks(hit.displayFacts) ?? []
        HStack(alignment: .top, spacing: 10) {
            StatusGlyphView(glyph: glyph)
            VStack(alignment: .leading, spacing: 2) {
                HStack(spacing: 6) {
                    Text(hit.title).lineLimit(1)
                    if let badge = scopeBadge(hit, l10n) {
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
                    if let what = matchLabel(hit.matchField, l10n) { Text(what) }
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
