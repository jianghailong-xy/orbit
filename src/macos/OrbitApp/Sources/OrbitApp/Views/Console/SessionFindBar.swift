import SwiftUI
import OrbitKit

/// What in-session find needs of the conversation it searches: the owner's console (`ConsoleModel`,
/// `GET /sessions/:id/events/search`) or the guest view (`GuestConversationModel`, the guest door's
/// search and paging).
@MainActor
protocol SessionFindHost: AnyObject {
    /// The server's hits over the whole session history.
    func searchEvents(query: String) async throws -> EventSearchResponse
    /// Page back (or forward) until `seq` is loaded, scroll to it, and return its row id.
    func jumpToSeq(_ seq: Int) async -> String?
    /// The oldest seq loaded, for a hit's "older history" tag.
    var findOldestSeq: Int? { get }
    /// What a matching message is called in the result list.
    var findUserHitLabel: String { get }
}

/// UI state and orchestration for in-session find (`GET /sessions/:id/events/search`), shared by
/// iOS (Option A: full search/list sheet-like overlay collapsing to a floating top pill bar) and
/// macOS / iPadOS (floating top-right find bar matching web's `SessionFind.tsx`).
@Observable
@MainActor
final class SessionFindState {
    var isOpen = false
    /// On iPhone, true shows the search input + full-height results list; tapping a hit (or pressing
    /// Search) collapses this to the compact floating top pill bar so the transcript fills the screen.
    var isListVisible = true
    var query = ""
    /// The query that produced the currently displayed `hits`, so snippet highlighting never runs
    /// ahead of the server's response while typing.
    var shownQuery = ""
    var hits: [EventSearchHit] = []
    var total = 0
    var totalCapped = false
    var cursor: Int? = nil
    var isSearching = false
    var isJumping = false
    var errorMessage: String? = nil
    /// The transcript row id of the hit we last jumped to, used to paint the current match in amber.
    var currentRowID: String? = nil
    /// Bumped whenever the input should take focus (open, ⌘F again, or tapping the compact pill).
    var focusTick = 0
    /// Incremented on every open/close/query change so an in-flight jump from a prior query drops.
    private var jumpGeneration = 0

    /// Active query for inline transcript highlighting (only while open and non-empty).
    var activeHighlightQuery: String? {
        guard isOpen else { return nil }
        let trimmed = shownQuery.trimmingCharacters(in: .whitespacesAndNewlines)
        return trimmed.isEmpty ? nil : trimmed
    }

    func open() {
        isOpen = true
        isListVisible = true
        focusTick &+= 1
    }

    func reopenList() {
        guard isOpen else { return }
        isListVisible = true
        focusTick &+= 1
    }

    func close() {
        jumpGeneration &+= 1
        isOpen = false
        isListVisible = true
        query = ""
        shownQuery = ""
        hits = []
        total = 0
        totalCapped = false
        cursor = nil
        isSearching = false
        isJumping = false
        errorMessage = nil
        currentRowID = nil
    }

    /// Debounced server search invoked from `.task(id: state.query)`. SwiftUI cancels the previous
    /// task automatically on every keystroke.
    func runSearch(using console: any SessionFindHost) async {
        guard isOpen else { return }
        let trimmed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !trimmed.isEmpty else {
            shownQuery = ""
            hits = []
            total = 0
            totalCapped = false
            cursor = nil
            currentRowID = nil
            isSearching = false
            errorMessage = nil
            return
        }
        isSearching = true
        errorMessage = nil
        do {
            try await Task.sleep(for: .milliseconds(SessionFindLogic.debounceMilliseconds))
        } catch {
            return
        }
        guard !Task.isCancelled, isOpen else { return }
        do {
            let response = try await console.searchEvents(query: trimmed)
            guard !Task.isCancelled, isOpen else { return }
            let changed = shownQuery != trimmed
            shownQuery = trimmed
            hits = response.hits
            total = response.total
            totalCapped = response.totalCapped == true
            if changed {
                cursor = nil
                currentRowID = nil
            }
            isSearching = false
        } catch {
            guard !Task.isCancelled, isOpen else { return }
            isSearching = false
            errorMessage = SessionFindCopy.searchFailed
        }
    }

    func jump(to index: Int, using console: any SessionFindHost, collapseList: Bool) {
        guard hits.indices.contains(index) else { return }
        let hit = hits[index]
        cursor = index
        if collapseList { isListVisible = false }
        jumpGeneration &+= 1
        let gen = jumpGeneration
        isJumping = true
        Task { @MainActor [weak self] in
            let rowID = await console.jumpToSeq(hit.seq)
            guard let self, self.jumpGeneration == gen, self.isOpen else { return }
            self.currentRowID = rowID
            self.isJumping = false
        }
    }

    func step(_ delta: Int, using console: any SessionFindHost, collapseList: Bool) {
        guard let next = SessionFindLogic.stepIndex(current: cursor, delta: delta, count: hits.count) else {
            return
        }
        jump(to: next, using: console, collapseList: collapseList)
    }
}

/// Renders the in-session find UI over the transcript:
/// - Compact (iPhone): full-screen search + match list while picking, collapsing into a compact
///   floating Liquid Glass top pill bar (`Option A`) when reading & stepping through matches.
/// - Wide (macOS / iPad): floating top-right card matching web's `SessionFind.tsx`.
struct SessionFindOverlay: View {
    @Bindable var state: SessionFindState
    let console: any SessionFindHost
    /// True on iPhone (`hSize == .compact`), false on macOS and iPad regular width.
    let compact: Bool
    @FocusState private var fieldFocused: Bool

    private var statusText: String {
        SessionFindLogic.statusText(
            query: state.query,
            isSearching: state.isSearching,
            hitsCount: state.hits.count,
            total: state.total,
            totalCapped: state.totalCapped,
            cursor: state.cursor
        )
    }

    private var noMatches: Bool {
        !state.query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            && !state.isSearching
            && state.total == 0
    }

    var body: some View {
        Group {
            if compact {
                compactBody
            } else {
                wideBody
            }
        }
        .task(id: state.query) {
            await state.runSearch(using: console)
        }
        .onChange(of: state.focusTick, initial: true) { _, _ in
            guard state.isOpen, state.isListVisible || !compact else { return }
            Task { @MainActor in
                await Task.yield()
                fieldFocused = true
            }
        }
        #if os(macOS)
        .onExitCommand { state.close() }
        #endif
    }

    // MARK: - iPhone (Option A: Full list while searching -> Floating Top Pill while stepping)

    @ViewBuilder
    private var compactBody: some View {
        if state.isListVisible {
            compactSearchSheet
        } else {
            VStack(spacing: 0) {
                compactTopPill
                    .padding(.horizontal, 12)
                    .padding(.top, 6)
                Spacer(minLength: 0)
            }
            .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        }
    }

    private var compactSearchSheet: some View {
        VStack(spacing: 0) {
            HStack(spacing: 8) {
                HStack(spacing: 7) {
                    Image(systemName: "magnifyingglass")
                        .font(.orbitGlyph)
                        .foregroundStyle(.secondary)
                    TextField(SessionFindCopy.placeholder, text: $state.query)
                        .font(.orbitControl)
                        .textFieldStyle(.plain)
                        .focused($fieldFocused)
                        .submitLabel(.search)
                        .autocorrectionDisabled()
                        #if os(iOS)
                        .textInputAutocapitalization(.never)
                        #endif
                        .onSubmit {
                            if !state.hits.isEmpty {
                                fieldFocused = false
                                state.jump(to: state.cursor ?? 0, using: console, collapseList: true)
                            }
                        }
                        .accessibilityIdentifier("session-find-input")
                    if state.isSearching {
                        ProgressView().controlSize(.small)
                    } else if !state.query.isEmpty {
                        Button {
                            state.query = ""
                            fieldFocused = true
                        } label: {
                            Image(systemName: "xmark.circle.fill")
                                .font(.orbitGlyph)
                                .foregroundStyle(.tertiary)
                        }
                        .buttonStyle(.plain)
                        .accessibilityLabel(SessionFindCopy.clear)
                    }
                }
                .padding(.horizontal, 10)
                .frame(height: 36)
                .background(fieldFill, in: RoundedRectangle(cornerRadius: 10, style: .continuous))

                Button(SessionFindCopy.cancel) {
                    fieldFocused = false
                    state.close()
                }
                .font(.orbitControl)
                .foregroundStyle(Color.accentColor)
                .buttonStyle(.plain)
                .accessibilityIdentifier("session-find-cancel")
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 8)

            Divider()

            if let error = state.errorMessage {
                compactPlaceholder(icon: "exclamationmark.triangle", text: error)
            } else if state.query.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                compactPlaceholder(icon: "magnifyingglass", text: SessionFindCopy.emptyHint)
            } else if state.isSearching && state.hits.isEmpty {
                VStack(spacing: 10) {
                    ProgressView()
                    Text(SessionFindCopy.searching)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                }
                .frame(maxWidth: .infinity, maxHeight: .infinity)
            } else if state.hits.isEmpty {
                compactPlaceholder(icon: "magnifyingglass", text: SessionFindCopy.noMatches)
            } else {
                HStack {
                    Text(SessionFindLogic.listSummary(hitsCount: state.hits.count,
                                                      total: state.total,
                                                      totalCapped: state.totalCapped))
                        .font(.orbitLabel.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .monospacedDigit()
                    Spacer()
                    Text(SessionFindCopy.newestFirst)
                        .font(.orbitMeta)
                        .foregroundStyle(.tertiary)
                }
                .padding(.horizontal, 14)
                .padding(.vertical, 7)
                .background(subtleSurface)

                Divider()

                ScrollView {
                    LazyVStack(spacing: 0) {
                        ForEach(Array(state.hits.enumerated()), id: \.element.id) { index, hit in
                            hitRow(hit, index: index, collapseList: true)
                            if index < state.hits.count - 1 {
                                Divider().padding(.leading, 14)
                            }
                        }
                    }
                }
                #if os(iOS)
                .scrollDismissesKeyboard(.interactively)
                #endif
            }
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity, alignment: .top)
        .background(sheetBackground.ignoresSafeArea())
    }

    private func compactPlaceholder(icon: String, text: String) -> some View {
        VStack(spacing: 10) {
            Image(systemName: icon)
                .font(.title2)
                .foregroundStyle(.tertiary)
            Text(text)
                .font(.orbitSubtext)
                .foregroundStyle(.secondary)
                .multilineTextAlignment(.center)
                .padding(.horizontal, 32)
        }
        .frame(maxWidth: .infinity, maxHeight: .infinity)
    }

    private var compactTopPill: some View {
        HStack(spacing: 4) {
            Button {
                state.reopenList()
            } label: {
                HStack(spacing: 7) {
                    Image(systemName: "magnifyingglass")
                        .font(.orbitLabel.weight(.medium))
                        .foregroundStyle(.secondary)
                    Text(state.shownQuery.isEmpty ? state.query : state.shownQuery)
                        .font(.orbitSubtext.weight(.medium))
                        .foregroundStyle(.primary)
                        .lineLimit(1)
                        .truncationMode(.tail)
                    Spacer(minLength: 4)
                }
                .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .accessibilityLabel(SessionFindCopy.placeholder)
            .accessibilityIdentifier("session-find-reopen")

            if state.isJumping {
                ProgressView().controlSize(.small)
                    .padding(.horizontal, 4)
            } else {
                Text(statusText)
                    .font(.orbitLabel)
                    .monospacedDigit()
                    .foregroundStyle(noMatches ? Color.red : Color.secondary)
                    .padding(.horizontal, 4)
                    .fixedSize()
            }

            Divider().frame(height: 18).padding(.horizontal, 2)

            pillIconButton(systemName: "chevron.up", label: SessionFindCopy.previousMatch,
                           disabled: state.hits.isEmpty) {
                state.step(-1, using: console, collapseList: true)
            }
            pillIconButton(systemName: "chevron.down", label: SessionFindCopy.nextMatch,
                           disabled: state.hits.isEmpty) {
                state.step(1, using: console, collapseList: true)
            }
            pillIconButton(systemName: "xmark", label: SessionFindCopy.close, disabled: false) {
                state.close()
            }
        }
        .padding(.leading, 14)
        .padding(.trailing, 6)
        .frame(height: 42)
        .modifier(FindPillGlassSurface())
        .accessibilityIdentifier("session-find-pill")
    }

    private func pillIconButton(systemName: String, label: String, disabled: Bool,
                                action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(.orbitLabel.weight(.semibold))
                .foregroundStyle(disabled ? Color.secondary.opacity(0.4) : Color.primary)
                .frame(width: 32, height: 32)
                .contentShape(Circle())
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .accessibilityLabel(label)
    }

    // MARK: - Wide (macOS / iPadOS regular width — floating top-right card matching web)

    private var wideBody: some View {
        VStack(alignment: .trailing, spacing: 0) {
            HStack {
                Spacer(minLength: 0)
                wideCard
                    .frame(maxWidth: 420)
            }
            Spacer(minLength: 0)
        }
        .padding(.top, 12)
        .padding(.trailing, 20)
        .padding(.leading, 20)
    }

    private var wideCard: some View {
        VStack(spacing: 0) {
            HStack(spacing: 6) {
                Image(systemName: "magnifyingglass")
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                TextField(SessionFindCopy.placeholder, text: $state.query)
                    .font(.orbitSubtext)
                    .textFieldStyle(.plain)
                    .focused($fieldFocused)
                    .onSubmit {
                        state.step(1, using: console, collapseList: false)
                    }
                    .accessibilityIdentifier("session-find-input")

                if state.isJumping || state.isSearching {
                    ProgressView().controlSize(.small)
                        .frame(minWidth: 20)
                } else if !statusText.isEmpty {
                    Text(statusText)
                        .font(.orbitLabel)
                        .monospacedDigit()
                        .foregroundStyle(noMatches ? Color.red : Color.secondary)
                        .fixedSize()
                }

                wideIconButton(systemName: "chevron.up", label: SessionFindCopy.previousMatch,
                               disabled: state.hits.isEmpty) {
                    state.step(-1, using: console, collapseList: false)
                }
                wideIconButton(systemName: "chevron.down", label: SessionFindCopy.nextMatch,
                               disabled: state.hits.isEmpty) {
                    state.step(1, using: console, collapseList: false)
                }
                wideIconButton(systemName: "xmark", label: SessionFindCopy.close, disabled: false) {
                    state.close()
                }
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 7)

            if let error = state.errorMessage {
                Divider()
                Text(error)
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 12)
                    .padding(.vertical, 10)
            } else if !state.hits.isEmpty {
                Divider()
                ScrollViewReader { proxy in
                    ScrollView {
                        LazyVStack(spacing: 0) {
                            ForEach(Array(state.hits.enumerated()), id: \.element.id) { index, hit in
                                hitRow(hit, index: index, collapseList: false)
                                    .id(hit.id)
                                if index < state.hits.count - 1 {
                                    Divider()
                                }
                            }
                        }
                    }
                    .frame(maxHeight: 300)
                    .onChange(of: state.cursor) { _, newCursor in
                        if let idx = newCursor, state.hits.indices.contains(idx) {
                            proxy.scrollTo(state.hits[idx].id, anchor: .center)
                        }
                    }
                }
            }
        }
        .background(cardSurface, in: RoundedRectangle(cornerRadius: 10, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 10, style: .continuous)
            .strokeBorder(cardBorder, lineWidth: 1))
        .shadow(color: Color.black.opacity(0.14), radius: 12, x: 0, y: 4)
        .accessibilityIdentifier("session-find-bar")
    }

    private func wideIconButton(systemName: String, label: String, disabled: Bool,
                                action: @escaping () -> Void) -> some View {
        Button(action: action) {
            Image(systemName: systemName)
                .font(.orbitLabel.weight(.medium))
                .foregroundStyle(disabled ? Color.secondary.opacity(0.4) : Color.secondary)
                .frame(width: 24, height: 24)
                .contentShape(RoundedRectangle(cornerRadius: 6))
        }
        .buttonStyle(.plain)
        .disabled(disabled)
        .accessibilityLabel(label)
    }

    // MARK: - Shared Hit Row

    private func hitRow(_ hit: EventSearchHit, index: Int, collapseList: Bool) -> some View {
        let isSelected = state.cursor == index
        let isOlder: Bool = {
            guard let oldest = console.findOldestSeq else { return false }
            return hit.seq < oldest
        }()
        let isTool = SessionFindLogic.isToolHit(type: hit.type, toolName: hit.toolName)
        let label = SessionFindLogic.hitLabel(type: hit.type, toolName: hit.toolName, userLabel: console.findUserHitLabel)
        let time = RelativeTime.format(hit.ts)

        return Button {
            fieldFocused = false
            state.jump(to: index, using: console, collapseList: collapseList)
        } label: {
            VStack(alignment: .leading, spacing: 3) {
                HStack(alignment: .firstTextBaseline, spacing: 6) {
                    Text(label)
                        .font(.orbitLabel.weight(.semibold))
                        .foregroundStyle(isTool ? toolTint : Color.secondary)
                    if isOlder {
                        Text(SessionFindCopy.olderHistory)
                            .font(.orbitMeta)
                            .foregroundStyle(.secondary)
                            .padding(.horizontal, 5)
                            .padding(.vertical, 1)
                            .background(fieldFill, in: RoundedRectangle(cornerRadius: 4, style: .continuous))
                    }
                    Spacer(minLength: 6)
                    if let time {
                        Text(time)
                            .font(.orbitMeta)
                            .foregroundStyle(.tertiary)
                    }
                }
                highlightedSnippet(hit.snippet, query: state.shownQuery)
                    .font(.orbitSubtext)
                    .lineLimit(2)
                    .multilineTextAlignment(.leading)
            }
            .frame(maxWidth: .infinity, alignment: .leading)
            .padding(.horizontal, compact ? 14 : 12)
            .padding(.vertical, compact ? 10 : 7)
            .background(isSelected ? Color.accentColor.opacity(0.12) : Color.clear)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }

    private func highlightedSnippet(_ snippet: String, query: String) -> Text {
        let segments = SessionFindLogic.splitHighlight(snippet, query: query)
        return segments.reduce(Text("")) { acc, seg in
            if seg.match {
                var attr = AttributedString(seg.text)
                attr.backgroundColor = Color(red: 250 / 255, green: 204 / 255, blue: 21 / 255).opacity(0.45)
                return acc + Text(attr).foregroundColor(.primary)
            } else {
                return acc + Text(seg.text).foregroundColor(.primary)
            }
        }
    }

    // MARK: - Surfaces

    private var toolTint: Color {
        #if os(macOS)
        OrbitTokens.Palette.toneExec
        #else
        Color(red: 13 / 255, green: 148 / 255, blue: 136 / 255)
        #endif
    }

    private var fieldFill: Color {
        #if os(macOS)
        OrbitTokens.Palette.fillMuted
        #else
        Color(uiColor: .secondarySystemBackground)
        #endif
    }

    private var subtleSurface: Color {
        #if os(macOS)
        OrbitTokens.Palette.bgSubtle
        #else
        Color(uiColor: .secondarySystemBackground).opacity(0.6)
        #endif
    }

    private var sheetBackground: Color {
        #if os(macOS)
        OrbitTokens.Palette.bgBase
        #else
        Color(uiColor: .systemBackground)
        #endif
    }

    private var cardSurface: Color {
        #if os(macOS)
        OrbitTokens.Palette.bgRaised
        #else
        Color(uiColor: .secondarySystemGroupedBackground)
        #endif
    }

    private var cardBorder: Color {
        #if os(macOS)
        OrbitTokens.Palette.border
        #else
        Color(uiColor: .separator)
        #endif
    }
}

/// Liquid Glass surface on iOS 26+, crisp frosted pill fallback on iOS 17–25 & macOS.
private struct FindPillGlassSurface: ViewModifier {
    func body(content: Content) -> some View {
        #if os(iOS)
        if #available(iOS 26.0, *) {
            content.glassEffect(.regular, in: Capsule())
        } else {
            content
                .background(.regularMaterial, in: Capsule())
                .overlay(Capsule().strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.5))
                .shadow(color: Color.black.opacity(0.12), radius: 10, x: 0, y: 4)
        }
        #else
        content
            .background(.regularMaterial, in: Capsule())
            .overlay(Capsule().strokeBorder(Color.primary.opacity(0.12), lineWidth: 0.5))
            .shadow(color: Color.black.opacity(0.12), radius: 10, x: 0, y: 4)
        #endif
    }
}
