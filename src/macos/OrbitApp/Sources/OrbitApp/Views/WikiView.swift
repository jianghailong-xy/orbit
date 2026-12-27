import SwiftUI
import OrbitKit
#if os(iOS)
import UIKit
#elseif os(macOS)
import AppKit
#endif

// The Wiki's three pages — the home page, one entry, and Review — drawn from what the server said and
// nothing else. Each page takes its reads and a set of actions; where a press goes is decided by the
// screen that mounts it (`WikiScreens.swift`), so a page draws the same in the app, in a three-column
// shell and in a screenshot probe.
//
// The bands, sections and cards are the web phone's, block for block and in its order (mocks 06–09,
// `WikiHome.tsx`, `WikiEntryDrawer.tsx`, `WikiReviewPage.tsx`), and every word is `WikiCopy`'s — which
// `WikiCopyParityTests` looks up in the web source. The order itself is `WikiLogic.HomeBand` and
// `WikiLogic.EntrySection`, which the pages iterate rather than restate.

// MARK: - the home page

/// Where a press on the home page goes.
struct WikiHomeActions {
    var openEntry: (String) -> Void = { _ in }
    var pickSpace: (String) -> Void = { _ in }
    var search: (String) async -> WikiSearchResponse? = { _ in nil }
    /// The space's Wiki settings: the gear in the bar (mock 12 ①) and Manage spaces.
    var openSettings: () -> Void = {}
    /// New wiki…, the head picker's item under the spaces: the Create wiki form.
    var createWiki: () -> Void = {}
    /// The Contents sheet — the directory — from the list button in the bar (mock 30 ③).
    var openContents: () -> Void = {}
    /// Activity, from the bar's history mark (design §12.3.2).
    var openActivity: () -> Void = {}
    /// The space's public link (share-links §10): the Share panel, from the bar's globe.
    var openShare: () -> Void = {}
    /// A document's page (mock 24), from its row, or from a folded row's titles.
    var openDoc: (String) -> Void = { _ in }
    /// A document's page at one of its sections, from a search result.
    var openSection: (String, String) -> Void = { _, _ in }
    /// A topic's article, before a plan is confirmed.
    var openArticle: (String) -> Void = { _ in }
    /// Browse by category and the A–Z index, at the foot (mock 31 ①).
    var openBrowse: () -> Void = {}
    var openIndex: () -> Void = {}
    /// The home's first read again, after it failed.
    var retry: () -> Void = {}
    /// What a step of the setup card offers (mock 41).
    var startAction: (WikiStartLogic.ActionTo) -> Void = { _ in }
}

/// One space's home (design §12.3.1, mocks 30 ③, 31 ① ③ ⑥ ⑦): the large title with the space beside it, the
/// line that says what the space holds, the search, the principles when there are any, then the documents —
/// each category a group of cards on the grouped background, each written document its number, title and two
/// lines of lead, what is not written yet folded into one row — and Browse by category · A–Z index at the
/// foot. Its bands are `WikiLogic.HomeBand`'s, in their order. How the wiki is kept is Activity's, behind the
/// bar's history mark with what waits on the owner on it — but for the setup card, which stands in the documents
/// band until there is something to read (mock 41).
///
/// WHAT IS KNOWN IS DRAWN AT ONCE: the head is the spaces list the drawer has already read; the line and the
/// documents are grey bars (`.redacted`) until the home's own first read is in.
///
/// BESIDE THE DIRECTORY — the iPad's and the Mac's middle column (mock 32) — the page has no head: the title
/// and the space head that column, which also holds Browse and the A–Z index, and the bar needs no Contents.
struct WikiHomePage: View {
    @Environment(\.l10n) private var l10n
    /// The space on screen and every space: the head, from the spaces list.
    let space: WikiSpace
    let spaces: [WikiSpace]
    /// The space's principles, oldest recorded first (`WikiLogic.principles`).
    var principles: [WikiEntry] = []
    /// The line under the head (`WikiLogic.homeLine`): nil, a grey bar, while the first read is out.
    var line: String? = nil
    var documents: WikiLogic.HomeDocuments = .loading
    /// The setup card, as the plan reads; nil until the plan is in. The documents band says whether it is drawn.
    var start: WikiStartLogic.Card? = nil
    /// A write is on its way: the setup card's Draft plan takes no second press.
    var busy = false
    /// When the reader last looked (`WikiSeenLog`): what the principles' blue dots mark; nil marks none.
    var seen: Double? = nil
    /// The first read failed: said where the documents would be, with Retry.
    var failed = false
    /// What waits on the owner across every space — the drawer's number — on the bar's Activity button.
    var waiting = 0
    /// The space has a public link open: the bar's globe is green.
    var shareLive = false
    /// Drawn beside the directory column: no head, no Contents in the bar, no foot.
    var besideContents = false
    var actions = WikiHomeActions()

    @State private var search = WikiSearchRun()
    /// The page's own header carries the title; the bar takes it once the header scrolls away, which
    /// is the system's large title collapsing into the bar.
    @State private var headerOnScreen = true
    /// Every principle, past the first three (`All N ›`).
    @State private var allPrinciples = false
    /// The categories whose documents not written yet are listed, their folded row opened.
    @State private var unfolded: Set<String> = []

    /// On the Mac the web's column carries Activity, Share and Settings (its row and foot), so the page's bar has none.
    private var barOnTheColumn: Bool {
        #if os(macOS)
        besideContents
        #else
        false
        #endif
    }

    /// The bands that ride under the head on the page's own background, the way the web's frame draws them
    /// over the home: the line and the search. The rest are the home's cards.
    private static let underHead: Set<WikiLogic.HomeBand> = [.state, .search]

    var body: some View {
        #if os(macOS)
        if besideContents {
            MacWikiHomePage(principles: principles, line: line, documents: documents, start: start,
                            busy: busy, seen: seen, failed: failed, actions: actions)
        } else {
            phoneBody
        }
        #else
        phoneBody
        #endif
    }

    private var phoneBody: some View {
        List {
            Section {
                if !besideContents {
                    header
                        .onAppear { headerOnScreen = true }
                        .onDisappear { headerOnScreen = false }
                        .wikiHomeOnBackground()
                }
                ForEach(WikiLogic.HomeBand.allCases.filter { Self.underHead.contains($0) }, id: \.self) { band in
                    self.band(band)
                }
            }
            if search.active {
                WikiSearchResults(run: search, openEntry: actions.openEntry, openSection: actions.openSection)
            } else {
                ForEach(WikiLogic.HomeBand.allCases.filter { !Self.underHead.contains($0) }, id: \.self) { band in
                    self.band(band)
                }
            }
        }
        .wikiHomeListStyle()
        // The line sits right under the title and the search under it (mock 30 ③): no 44 pt floor under a row.
        .environment(\.defaultMinListRowHeight, 0)
        .navigationTitle(besideContents || headerOnScreen ? "" : spaceName)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            // The bar's actions, in the web head's order — Contents, Activity, Share, Settings; icons all
            // (design §12.3.1, share-links mock 08 ⑥). Activity wears the drawer's orange number: what waits
            // on the owner. Beside the directory column there is no Contents to open.
            ToolbarItemGroup(placement: .primaryAction) {
                if !besideContents {
                    Button(action: actions.openContents) {
                        Image(systemName: "list.bullet")
                    }
                    .accessibilityLabel(WikiArticleCopy.contents(l10n))
                }
                if !barOnTheColumn {
                    Button(action: actions.openActivity) {
                        WikiActivityGlyph(waiting: waiting)
                    }
                    .accessibilityLabel(WikiCopy.activity(l10n))
                    .accessibilityValue(waiting > 0 ? WikiCopy.waitingOnYou(waiting, l10n: l10n) : "")
                    Button(action: actions.openShare) {
                        WikiShareGlyph(live: shareLive)
                    }
                    .accessibilityLabel(SharePanelCopy.share)
                    .accessibilityValue(shareLive ? SharePanelCopy.liveLink : "")
                    Button(action: actions.openSettings) {
                        Image(systemName: "gearshape")
                    }
                    .accessibilityLabel(WikiModeCopy.settings(l10n))
                }
            }
        }
        .task(id: search.key) { await search.run(actions.search) }
    }

    // MARK: header

    /// The space's name as the page's title, a picker among several — the web's page head (board docs/mocks/wiki-rail-name B).
    private var header: some View {
        HStack(alignment: .center, spacing: 10) {
            WikiSpacePicker(space: space, spaces: spaces, title: .largeTitle.bold(), pick: actions.pickSpace, manage: actions.openSettings,
                            create: actions.createWiki)
            Spacer(minLength: 0)
        }
        .padding(.top, 4)
    }

    /// The name the head shows, which the bar takes once the head scrolls away.
    private var spaceName: String {
        WikiSpaceLogic.names(spaces)[space.id] ?? space.title ?? space.slug
    }

    // MARK: the bands

    @ViewBuilder
    private func band(_ band: WikiLogic.HomeBand) -> some View {
        switch band {
        case .state:
            stateLine
                .wikiHomeOnBackground()
        case .search:
            searchField
                .wikiHomeOnBackground()
        case .principles:
            if !principles.isEmpty { principlesBand }
        case .documents:
            documentsBand
        case .more:
            if documents.listed && !besideContents { more }
        }
    }

    /// What the space holds (`35 documents · 5 written`), or a grey bar in its place while the first read is out.
    @ViewBuilder private var stateLine: some View {
        if let line {
            Text(line)
                .font(.orbitSubtext)
                .foregroundStyle(.secondary)
        } else {
            // Placeholder words, never numbers that could be read as the space's.
            Text(Self.linePlaceholder)
                .font(.orbitSubtext)
                .redacted(reason: .placeholder)
                .accessibilityHidden(true)
        }
    }

    private static let linePlaceholder = "The documents are on their way"

    /// The search under the title — the web phone's search line, and the owner's call for iOS
    /// (2026-09-25): under the title, never at the bottom of the screen.
    private var searchField: some View {
        HStack(spacing: 8) {
            Image(systemName: "magnifyingglass")
                .foregroundStyle(.secondary)
            TextField(WikiCopy.searchPlaceholder(l10n), text: $search.query)
                .textFieldStyle(.plain)
                .font(.orbitControl)
                .autocorrectionDisabled()
                #if os(iOS)
                .textInputAutocapitalization(.never)
                .submitLabel(.search)
                #endif
            if !search.query.isEmpty {
                Button {
                    search.query = ""
                } label: {
                    Image(systemName: "xmark.circle.fill").foregroundStyle(.secondary)
                }
                .buttonStyle(.plain)
                .accessibilityLabel(l10n.t(OrbitL10n.Common.clear))
            }
        }
        .padding(.horizontal, 10)
        .padding(.vertical, 8)
        .background(Color.primary.opacity(0.06), in: RoundedRectangle(cornerRadius: 10, style: .continuous))
    }

    /// The principles (mock 31 ③): the owner's, the first three a title a row with its day, then `All N ›`.
    private var principlesBand: some View {
        Section {
            ForEach(allPrinciples ? principles : Array(principles.prefix(WikiLogic.principlesShown))) { entry in
                WikiDocRow(mark: .pin, title: entry.displayTitle,
                           fresh: seen.map { WikiSeenLog.isNew(entry.validFrom, seen: $0) } ?? false,
                           end: WikiLogic.shortDay(entry.validFrom) ?? "") {
                    actions.openEntry(entry.id)
                }
            }
        } header: {
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(WikiCopy.principles(l10n))
                    .font(.orbitSubtext.weight(.semibold))
                    .foregroundStyle(wikiHomeHeadColor)
                Text("\(principles.count)")
                    .font(.orbitSubtext.monospacedDigit())
                    .foregroundStyle(Color.secondary)
                WikiBadge(text: WikiCopy.trustLabel(.owner, l10n: l10n), tone: .owner)
                Spacer(minLength: 8)
                if !allPrinciples && principles.count > WikiLogic.principlesShown {
                    Button(WikiCopy.allPrinciples(principles.count, l10n: l10n)) { allPrinciples = true }
                        .font(.orbitSubtext)
                        .buttonStyle(.borderless)
                }
            }
            .textCase(nil)
        }
    }

    /// The documents by category (mock 30 ③), the topic articles before a plan, or grey bars while the first read
    /// is out (mock 31 ⑦) — and, until any of it can be read, the setup card: alone, or above a plan's categories
    /// while none of their documents is written (mock 41 ⑦).
    @ViewBuilder private var documentsBand: some View {
        switch documents {
        case .loading:
            if failed { failure } else { skeleton }
        case .categories(let categories, let nothingWritten):
            if nothingWritten { startCard }
            ForEach(categories) { category in self.category(category) }
        case .topics(let groups):
            ForEach(groups) { group in topics(group) }
        case .start:
            startCard
        }
    }

    /// The setup card, once the plan it reads is in.
    @ViewBuilder private var startCard: some View {
        if let start { WikiStartSection(card: start, busy: busy, act: actions.startAction) }
    }

    /// One category: its written documents with their leads, then one row for the rest — `+3 not written yet`,
    /// or `3 documents · Not written yet` when none is — which opens to their titles in grey (mock 26 ②).
    private func category(_ category: WikiDocLogic.HomeCategory) -> some View {
        let open = unfolded.contains(category.key)
        return Section {
            ForEach(category.written) { doc in
                WikiDocRow(mark: .number(doc.number), title: doc.title, line: doc.lead, lead: true, fresh: doc.fresh) {
                    actions.openDoc(doc.slug)
                }
            }
            if let folded = WikiDocLogic.notWrittenRow(category, l10n: l10n) {
                WikiDocFoldedRow(text: folded, open: open) { fold(category.key) }
                if open {
                    ForEach(category.notWritten) { doc in
                        WikiDocRow(mark: .number(doc.number), title: doc.title, line: WikiDocCopy.notWrittenShort(l10n), muted: true) {
                            actions.openDoc(doc.slug)
                        }
                    }
                }
            }
        } header: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                Text("\(category.number)")
                    .font(.orbitSubtext.monospacedDigit())
                    .foregroundStyle(Color.secondary)
                Text(category.title)
                    .font(.orbitSubtext.weight(.semibold))
                    .foregroundStyle(wikiHomeHeadColor)
            }
            .textCase(nil)
        }
    }

    /// A folded row pressed: its titles listed, or folded away again.
    private func fold(_ key: String) {
        if unfolded.contains(key) {
            unfolded.remove(key)
        } else {
            unfolded.insert(key)
        }
    }

    /// Before a plan is confirmed: a category of the directory, each topic's article a title a row.
    @ViewBuilder
    private func topics(_ group: WikiArticleLogic.DirectoryGroup) -> some View {
        #if os(macOS)
        if besideContents { topicsCard(group) } else { phoneTopics(group) }
        #else
        phoneTopics(group)
        #endif
    }

    #if os(macOS)
    /// The web's home card: a bordered, rounded block whose first line is the category's name at 15 pt semibold and
    /// whose rows are 42 pt tall, titles 14 pt semibold, a chevron at the right, a hairline between them.
    private func topicsCard(_ group: WikiArticleLogic.DirectoryGroup) -> some View {
        Section {
            VStack(spacing: 0) {
                Text(group.title)
                    .font(.orbitCardTitle)
                    .foregroundStyle(OrbitTokens.Palette.text1)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .padding(.horizontal, 18)
                    .frame(height: 46)
                ForEach(group.topics) { topic in
                    Divider().overlay(OrbitTokens.Palette.borderSubtle).padding(.horizontal, 18)
                    Button { actions.openArticle(topic.slug) } label: {
                        HStack {
                            Text(topic.title)
                                .font(.orbitListTitle.weight(.semibold))
                                .foregroundStyle(OrbitTokens.Palette.text1)
                            Spacer(minLength: 8)
                            Image(systemName: "chevron.right")
                                .font(.orbitChevron)
                                .foregroundStyle(OrbitTokens.Palette.text4)
                        }
                        .padding(.horizontal, 18)
                        .frame(height: 42)
                        .contentShape(Rectangle())
                    }
                    .buttonStyle(.plain)
                }
            }
            .background(OrbitTokens.Palette.bgBase, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
            .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.borderSubtle, lineWidth: 1))
            .listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
            .listRowInsets(EdgeInsets(top: 6, leading: OrbitTokens.Space.paneGutter, bottom: 6, trailing: OrbitTokens.Space.paneGutter))
        }
    }
    #endif

    private func phoneTopics(_ group: WikiArticleLogic.DirectoryGroup) -> some View {
        Section {
            ForEach(group.topics) { topic in
                WikiDocRow(mark: nil, title: topic.title) { actions.openArticle(topic.slug) }
            }
        } header: {
            Text(group.title)
                .font(.orbitSubtext.weight(.semibold))
                .foregroundStyle(wikiHomeHeadColor)
                .textCase(nil)
        }
    }

    /// The documents' first read (mock 31 ⑦): a category's bar, then four documents' — number, title, two lines.
    private static let skeletonRows = [
        ("Product and capabilities", "Orbit is a self-hosted control room for coding agents that run on machines of your own."),
        ("System architecture and data flow", "The server keeps the intent and the history; registered runners run the agents."),
        ("Task lifecycle and its dependencies", "A task is a durable unit of queued work a runner claims and reports back on."),
        ("Session runs and recovery", "A session is a resumable conversation of many turns on one runner and one runtime."),
    ]

    private var skeleton: some View {
        Section {
            ForEach(Self.skeletonRows.indices, id: \.self) { index in
                WikiDocRow(mark: .number("0.0"), title: Self.skeletonRows[index].0, line: Self.skeletonRows[index].1,
                           lead: true, end: "") {}
            }
        } header: {
            Text("0  Product overview")
                .font(.orbitSubtext.weight(.semibold))
                .textCase(nil)
        }
        .redacted(reason: .placeholder)
        .disabled(true)
        .accessibilityHidden(true)
    }

    /// The first read failed, and nothing of it is in hand.
    private var failure: some View {
        Section {
            VStack(alignment: .leading, spacing: 6) {
                Text(l10n.t(OrbitL10n.Wiki.wikiLoadFailed))
                    .font(.orbitSubtext.weight(.semibold))
                Text(l10n.t(OrbitL10n.Wiki.checkConnection))
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                Button(l10n.t(OrbitL10n.Common.retry), action: actions.retry)
                    .buttonStyle(.borderless)
            }
            .padding(.vertical, 4)
        }
    }

    /// The ways to everything else (mock 31 ①): Browse by category · A–Z index.
    private var more: some View {
        Section {
            HStack(spacing: 18) {
                Button(action: actions.openBrowse) {
                    Label(WikiArticleCopy.browse(l10n), systemImage: "square.grid.2x2")
                }
                Button(action: actions.openIndex) {
                    Label(WikiArticleCopy.azIndex(l10n), systemImage: "textformat.abc")
                }
                Spacer(minLength: 0)
            }
            .font(.orbitSubtext)
            .imageScale(.small)
            .buttonStyle(.borderless)
            .wikiHomeOnBackground()
        }
    }
}

/// The setup card (mock 41): a section whose head is the card's title with its lead under it, and a row a step — a
/// numbered circle (a tick when done, amber waits on the owner, blue is the server at work, grey has not come yet), then
/// the title, the text, how far the writing has got, the note and at most one prominent button (`WikiStartCard.tsx`).
struct WikiStartSection: View {
    @Environment(\.l10n) private var l10n
    let card: WikiStartLogic.Card
    var busy = false
    var act: (WikiStartLogic.ActionTo) -> Void = { _ in }

    var body: some View {
        Section {
            ForEach(Array(card.steps.enumerated()), id: \.element.id) { index, step in
                row(step, number: index + 1)
            }
        } header: {
            VStack(alignment: .leading, spacing: 2) {
                Text(card.title)
                    .font(.title3.bold())
                    .foregroundStyle(Color.primary)
                    .accessibilityAddTraits(.isHeader)
                Text(card.lead)
                    .font(.orbitLabel)
                    .foregroundStyle(Color.secondary)
                    .fixedSize(horizontal: false, vertical: true)
            }
            .textCase(nil)
        }
    }

    private func row(_ step: WikiStartLogic.Step, number: Int) -> some View {
        let moving = step.state == .wait || step.state == .run
        return HStack(alignment: .top, spacing: 11) {
            WikiStartMark(state: step.state, number: number)
            VStack(alignment: .leading, spacing: 2) {
                Text(step.title)
                    .font(.orbitProse.weight(moving ? .semibold : .regular))
                    .foregroundStyle(step.state == .todo ? Color.secondary : Color.primary)
                Text(step.text)
                    .font(.orbitSubtext)
                    .foregroundStyle(moving ? Color.primary : Color.secondary)
                    .fixedSize(horizontal: false, vertical: true)
                if let progress = step.progress {
                    ProgressView(value: Double(progress.done), total: Double(max(1, progress.total)))
                        .padding(.top, 7)
                    if let now = progress.now {
                        (Text(WikiPlanCopy.writingNow(l10n)) + Text(" ") + Text(now).bold())
                            .font(.orbitLabel)
                            .fixedSize(horizontal: false, vertical: true)
                    }
                }
                if let note = step.note {
                    Text(note)
                        .font(.orbitLabel)
                        .foregroundStyle(Color.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                if let action = step.action { button(action) }
            }
        }
        .padding(.vertical, 4)
    }

    /// At most one is prominent: what the owner has to press. The other is the way to the plan while the server works.
    private func button(_ action: WikiStartLogic.Action) -> some View {
        Group {
            if action.primary {
                Button(action.label) { act(action.to) }
                    .buttonStyle(.borderedProminent)
            } else {
                Button(action.label) { act(action.to) }
                    .buttonStyle(.bordered)
            }
        }
        .buttonBorderShape(.capsule)
        .fontWeight(.semibold)
        .disabled(busy && action.to == .draft)
        .padding(.top, 7)
    }
}

/// A step's circle: its number, or a tick once it is done, in the Wiki's colours.
private struct WikiStartMark: View {
    let state: WikiStartLogic.StepState
    let number: Int

    private var fill: Color {
        switch state {
        case .done: return WikiPalette.color(.green).opacity(0.12)
        case .wait: return WikiPalette.color(.amber)
        case .run:  return WikiPalette.color(.blue)
        case .todo: return Color.clear
        }
    }

    private var edge: Color {
        switch state {
        case .done: return WikiPalette.color(.green).opacity(0.35)
        case .wait, .run: return fill
        case .todo: return Color.secondary.opacity(0.4)
        }
    }

    private var ink: Color {
        switch state {
        case .done: return WikiPalette.color(.green)
        case .wait, .run: return Color.white
        case .todo: return Color.secondary
        }
    }

    var body: some View {
        ZStack {
            Circle().fill(fill)
            Circle().strokeBorder(edge, lineWidth: 1)
            if state == .done {
                Image(systemName: "checkmark")
                    .font(.orbitMeta.weight(.bold))
            } else {
                Text("\(number)")
                    .font(.orbitLabel.weight(.semibold).monospacedDigit())
            }
        }
        .foregroundStyle(ink)
        .frame(width: 24, height: 24)
        .padding(.top, 1)
    }
}

/// The Wiki of an account with no wiki (mock 41 ⑧): the title, then the setup card, whose first step makes one — and,
/// while Trash holds a wiki, how many it holds and Open Trash under the card (docs/mocks/wiki-trash).
struct WikiFirstStartPage: View {
    @Environment(\.l10n) private var l10n
    let card: WikiStartLogic.Card
    var trashed = 0
    var openTrash: () -> Void = {}
    var act: (WikiStartLogic.ActionTo) -> Void = { _ in }

    var body: some View {
        List {
            ForEach(WikiFirstStartListLogic.rows(trashed: trashed)) { row in
                switch row {
                case .title:
                    Section {
                        Text(WikiCopy.title(l10n))
                            .font(.largeTitle.bold())
                            .accessibilityAddTraits(.isHeader)
                            .padding(.top, 4)
                            .wikiHomeOnBackground()
                    }
                case .start:
                    WikiStartSection(card: card, act: act)
                case .trash:
                    Section {
                        Button(WikiModeCopy.trashOpenTrash(l10n), action: openTrash)
                    } header: {
                        Text(WikiModeCopy.trashHoldsWhenEmpty(trashed, l10n: l10n))
                            .textCase(nil)
                    }
                }
            }
        }
        .wikiHomeListStyle()
        .environment(\.defaultMinListRowHeight, 0)
        .navigationTitle("")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
    }
}

/// The space beside the title, by the name a reader knows it by (design §12.3.4, mock 31 ④) — the home's head
/// on a phone, the directory column's beside it. It is always a menu, even with one space, since it is the way to
/// New wiki… (no sidebar or drawer has that row): every space, the current one ticked in the leading column, its name
/// the title and the repository and documents the line under it — what waits in each an amber number at the row's
/// end, which a system menu has no place for, so iOS draws the menu in a popover — and under a divider New wiki… — the Create wiki form (docs/wiki-explicit-creation-
/// design.md §3.4, board 46 part 4 ③) — then Manage spaces at the foot, into Wiki settings. Trash is not in it: it
/// opens from Wiki settings (docs/mocks/wiki-trash/02-trash-entry).
///
/// Given a `title` font, the name is the head's title (board docs/mocks/wiki-rail-name B): no capsule, the name in that
/// type, and a small chevron after it that opens the same menu.
struct WikiSpacePicker: View {
    @Environment(\.l10n) private var l10n
    let space: WikiSpace
    let spaces: [WikiSpace]
    var title: Font? = nil
    var pick: (String) -> Void = { _ in }
    var manage: () -> Void = {}
    var create: () -> Void = {}
    #if os(iOS)
    @State private var showMenu = false
    /// What the pressed row does, run once the popover has gone: UIKit drops a sheet raised while it is still up.
    @State private var pending: (() -> Void)?
    #endif

    var body: some View {
        let names = WikiSpaceLogic.names(spaces)
        let name = names[space.id] ?? space.title ?? space.slug
        if let title {
            titled(name, names: names, font: title)
        } else {
            capsule(name, names: names)
        }
    }

    private func titled(_ name: String, names: [String: String], font: Font) -> some View {
        #if os(macOS)
        OrbitMenu(align: .leading, minWidth: 260, maxWidth: 420) {
            macMenuNodes(names)
        } label: { _ in
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(name)
                    .font(font)
                    .lineLimit(1)
                Image(systemName: "chevron.down")
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
            .foregroundStyle(OrbitTokens.Palette.text1)
            .contentShape(Rectangle())
        }
        .accessibilityAddTraits(.isHeader)
        .accessibilityLabel(WikiCopy.spacePickerHint(l10n))
        .accessibilityValue(name)
        #else
        spaceMenu(names) {
            #if os(macOS)
            MacWikiSpaceTrigger {
                HStack(alignment: .center, spacing: 6) {
                    Text(name)
                        .font(font)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .lineLimit(1)
                    Image(systemName: "chevron.down")
                        .font(.orbitChevron)
                        .foregroundStyle(OrbitTokens.Palette.text3)
                }
            }
            #else
            HStack(alignment: .firstTextBaseline, spacing: 6) {
                Text(name)
                    .font(font)
                    .lineLimit(1)
                Image(systemName: "chevron.down")
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(.secondary)
            }
            .foregroundStyle(Color.primary)
            .contentShape(Rectangle())
            #endif
        }
        #if os(macOS)
        .menuStyle(.button)
        .buttonStyle(.plain)
        .fixedSize(horizontal: false, vertical: true)
        #endif
        .accessibilityAddTraits(.isHeader)
        .accessibilityLabel(WikiCopy.spacePickerHint(l10n))
        .accessibilityValue(name)
        #endif
    }

    #if os(macOS)
    @OrbitMenuBuilder
    private func macMenuNodes(_ names: [String: String]) -> [OrbitMenuNode] {
        OrbitMenuSection {
            for row in WikiSpaceLogic.menuRows(spaces, names: names, l10n: l10n) {
                OrbitMenuAction(
                    row.name,
                    subtitle: row.subtitle(sayWaiting: false),
                    selected: row.id == space.id,
                    trailing: row.waiting > 0 ? .text("\(row.waiting)", tone: .warning) : nil
                ) {
                    pick(row.slug)
                }
            }
        }
        OrbitMenuSection {
            OrbitMenuAction(WikiStartCopy.newWiki(l10n), systemImage: "plus", action: create)
            OrbitMenuAction(WikiCopy.manageSpaces(l10n), systemImage: "gearshape", action: manage)
        }
    }
    #endif

    #if os(iOS)
    private func spaceMenu(_ names: [String: String], @ViewBuilder label: () -> some View) -> some View {
        Button { showMenu = true } label: { label() }
            .buttonStyle(.plain)
            .popover(isPresented: $showMenu, arrowEdge: .top) {
                // As tall as its rows, scrolling only when they do not fit.
                ViewThatFits(in: .vertical) {
                    menuRows(names)
                    ScrollView { menuRows(names) }
                }
                .frame(width: 320)
                .presentationCompactAdaptation(.popover)
                .onDisappear {
                    guard let action = pending else { return }
                    pending = nil
                    DispatchQueue.main.async { action() }
                }
            }
    }

    private func menuRows(_ names: [String: String]) -> some View {
        VStack(alignment: .leading, spacing: 0) {
            ForEach(WikiSpaceLogic.menuRows(spaces, names: names, l10n: l10n)) { row in
                let current = row.id == space.id
                menuRow(symbol: current ? "checkmark" : nil, action: { if !current { pick(row.slug) } }) {
                    VStack(alignment: .leading, spacing: 2) {
                        Text(row.name)
                        Text(row.subtitle(sayWaiting: false))
                            .font(.footnote)
                            .foregroundStyle(.secondary)
                    }
                    .fixedSize(horizontal: false, vertical: true)
                    Spacer(minLength: 8)
                    if row.waiting > 0 {
                        WikiWaitingBadge(count: row.waiting)
                            .accessibilityLabel(WikiCopy.waitingOnYou(row.waiting, l10n: l10n))
                    }
                }
                .accessibilityAddTraits(current ? .isSelected : [])
            }
            Divider()
                .padding(.horizontal, 16)
                .padding(.vertical, 6)
            menuRow(symbol: "plus", action: create) {
                Text(WikiStartCopy.newWiki(l10n))
                Spacer(minLength: 0)
            }
            .accessibilityIdentifier("wiki-picker-new-wiki")
            menuRow(symbol: "gearshape", action: manage) {
                Text(WikiCopy.manageSpaces(l10n))
                Spacer(minLength: 0)
            }
        }
        .padding(.vertical, 8)
    }

    /// One row: its mark in the leading column every row keeps, so the names line up, then its content.
    private func menuRow(symbol: String?, action: @escaping () -> Void,
                         @ViewBuilder content: () -> some View) -> some View {
        Button {
            pending = action
            showMenu = false
        } label: {
            HStack(spacing: 12) {
                Image(systemName: symbol ?? "checkmark")
                    .opacity(symbol == nil ? 0 : 1)
                    .frame(width: 22)
                    .accessibilityHidden(true)
                content()
            }
            .foregroundStyle(Color.primary)
            .padding(.horizontal, 16)
            .padding(.vertical, 10)
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
    }
    #endif

    private func capsule(_ name: String, names: [String: String]) -> some View {
        #if os(macOS)
        OrbitMenu(align: .leading, minWidth: 260, maxWidth: 420) {
            macMenuNodes(names)
        } label: { isOpen in
            HStack(spacing: 4) {
                Text(name)
                    .font(.orbitLabel.weight(.semibold))
                    .lineLimit(1)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.orbitMeta.weight(.semibold))
            }
            .foregroundStyle(OrbitTokens.Palette.text1)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(isOpen ? OrbitTokens.Palette.bgHoverStrong : OrbitTokens.Palette.fillMuted, in: Capsule())
        }
        .accessibilityLabel(WikiCopy.spacePickerHint(l10n))
        .accessibilityValue(name)
        #else
        spaceMenu(names) {
            HStack(spacing: 4) {
                Text(name)
                    .font(.orbitLabel.weight(.semibold))
                    .lineLimit(1)
                Image(systemName: "chevron.up.chevron.down")
                    .font(.orbitMeta.weight(.semibold))
            }
            .foregroundStyle(Color.primary)
            .padding(.horizontal, 12)
            .padding(.vertical, 6)
            .background(Color.primary.opacity(0.07), in: Capsule())
        }
        .accessibilityLabel(WikiCopy.spacePickerHint(l10n))
        .accessibilityValue(name)
        #endif
    }
}

/// A category's (and the principles') head over its card: the mock's dark grey, given as an absolute colour — in a
/// section header the hierarchical `.secondary` resolves against the header's own grey and comes out paler.
private let wikiHomeHeadColor = Color.primary.opacity(0.62)

private extension View {
    /// A row of the home that stands on the page's background rather than in a card: the head, the line, the
    /// search and the foot.
    func wikiHomeOnBackground() -> some View {
        self.listRowBackground(Color.clear)
            .listRowSeparator(.hidden)
            .listRowInsets(EdgeInsets(top: 4, leading: 0, bottom: 4, trailing: 0))
    }

    /// The categories as groups of cards on the grouped background (mock 30 ③) on iOS, close together; the
    /// platform's inset list on macOS.
    @ViewBuilder func wikiHomeListStyle() -> some View {
        #if os(iOS)
        self.listStyle(.insetGrouped)
            .listSectionSpacing(.compact)
        #else
        self.listStyle(.inset)
        #endif
    }
}

/// Where a press on a management band's row goes: an entry's page, or a run's.
struct WikiBandActions {
    var openEntry: (String) -> Void = { _ in }
    var openRun: (String) -> Void = { _ in }
}

/// The management bands' rows (design §12.3.2): a band's heading, a decision, a change or a run of
/// Recently changed, and the week's use — the home's until its content takes their place, and
/// Activity's, which marks with a blue dot what came after the reader last looked.
struct WikiBandRows {
    let content: WikiHomeContent
    var now: Date = Date()
    var actions = WikiBandActions()
    var l10n: OrbitL10n = OrbitL10n(.en)

    /// A band's heading, as the first row of its band rather than a section header: a plain list pins
    /// its section headers, and on iOS 26 a pinned header has no backing, so it drew over the rows
    /// scrolling under it. The mock's headings scroll with their bands. `new` is Activity's line beside
    /// Recently changed — `4 new since you last looked` — in the blue of the dots it counts.
    func bandHeader(_ title: String, count: Int? = nil, badge: String? = nil,
                    hint: String? = nil, new: String? = nil) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 6) {
            Text(title)
                .font(.orbitSubtext.weight(.bold))
                .foregroundStyle(Color.primary)
            if let count {
                Text("\(count)")
                    .font(.orbitLabel.weight(.semibold))
                    .foregroundStyle(Color.secondary)
            }
            if let badge { WikiBadge(text: badge, tone: .owner) }
            if let hint {
                Text(hint).font(.orbitLabel).foregroundStyle(Color.secondary)
            }
            if let new {
                HStack(alignment: .firstTextBaseline, spacing: 4) {
                    Text("●").font(.orbitMeta)
                    Text(new).font(.orbitLabel.weight(.semibold))
                }
                .foregroundStyle(WikiPalette.color(.blue))
            }
            Spacer(minLength: 0)
        }
        .padding(.top, 14)
        .listRowSeparator(.hidden)
    }

    func empty(_ text: String) -> some View {
        Text(text)
            .font(.orbitLabel)
            .foregroundStyle(.secondary)
    }

    /// A decision, ADR-style: its title and the day it was decided, then whether it is in force.
    func decisionRow(_ entry: WikiEntry) -> some View {
        let status = entry.status.map({ WikiCopy.statusLabel($0, l10n: l10n) }) ?? ""
        let line = [status, entry.summary ?? ""].filter { !$0.isEmpty }.joined(separator: " · ")
        return Button { actions.openEntry(entry.id) } label: {
            WikiRowLabel(title: entry.displayTitle, time: entry.validFrom.flatMap(WikiDate.monthDay),
                         detail: line, struck: entry.isEnded)
        }
        .buttonStyle(.plain)
    }

    /// One change: the entry, when, and what happened to it — the same verbs as an entry's History —
    /// with the mark a review mode applied it with. `new` is Activity's: whether it came after the reader
    /// last looked, a blue dot or a grey one; the home draws none.
    func changeRow(_ item: WikiTimelineItem, new: Bool? = nil) -> some View {
        let ended = item.status == .retired || item.status == .superseded || item.status == .rejected
        let kind = item.kind.map({ WikiCopy.kindLabel($0, l10n: l10n) }) ?? ""
        let line = [WikiLogic.changeVerb(item, l10n: l10n), kind].filter { !$0.isEmpty }.joined(separator: " · ")
        let marked = item.appliedByMode != nil && !ended && (item.trust == .auto || item.trust == .unreviewed)
        return Button {
            if let id = item.entryId { actions.openEntry(id) }
        } label: {
            WikiRowLabel(title: item.title ?? "—", time: item.at.flatMap { RelativeTime.format($0, now: now) },
                         detail: line, note: WikiLogic.changeNote(item, l10n: l10n), struck: ended,
                         mark: marked ? item.trust : nil, dot: new.map(Self.newDot))
        }
        .buttonStyle(.plain)
        .disabled(item.entryId == nil)
    }

    /// One run: who it was and when, then what it applied and with which marks (mock 12 ②). The row
    /// is the way in; Revert run… is on the run's own page. What it counts is the run's own read, which
    /// the home reads for every run it folds; until that answers, the changes the feed holds of it.
    func runRow(_ changesetId: String, origin: WikiChangesetOrigin?, at: String?, changes: Int,
                new: Bool? = nil) -> some View {
        let summary = content.run(changesetId).map(WikiModeLogic.runSummary)
        let line = ([WikiModeCopy.appliedChanges(summary?.applied ?? changes, l10n: l10n)] + (summary.map({ WikiModeLogic.runCounts($0, l10n: l10n) }) ?? []))
            .joined(separator: " · ")
        return Button {
            actions.openRun(changesetId)
        } label: {
            WikiRowLabel(title: WikiModeCopy.originWord(origin, l10n: l10n),
                         time: at.flatMap { RelativeTime.format($0, now: now) }, detail: line,
                         dot: new.map(Self.newDot))
        }
        .buttonStyle(.plain)
    }

    /// The week's use: how many sessions were handed the wiki and how many searches it answered,
    /// then the entries used most.
    @ViewBuilder var usage: some View {
        if content.usedThisWeek, let usage = content.space.usage {
            HStack(spacing: 18) {
                stat(usage.sessionsPushed ?? 0, WikiCopy.sessionsReceived(l10n))
                stat(usage.searches ?? 0, WikiCopy.searches(l10n))
                Spacer(minLength: 0)
            }
            ForEach(content.mostUsed) { used in
                Button { actions.openEntry(used.entryId) } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(used.title ?? used.entryId)
                            .font(.orbitProse)
                            .foregroundStyle(Color.primary)
                            .lineLimit(1)
                        Spacer(minLength: 8)
                        Text("\(used.total ?? 0)×")
                            .font(.orbitLabel.monospacedDigit())
                            .foregroundStyle(Color.secondary)
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        } else {
            empty(WikiCopy.noAgentsYet(l10n))
        }
    }

    private func stat(_ value: Int, _ label: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 5) {
            Text("\(value)").font(.orbitSubtext.weight(.semibold).monospacedDigit())
            Text(label).font(.orbitLabel).foregroundStyle(.secondary)
        }
    }

    /// Blue for what came after the reader last looked, grey for what came before.
    private static func newDot(_ new: Bool) -> Color {
        new ? WikiPalette.color(.blue) : Color.secondary.opacity(0.5)
    }
}

/// A band's row: a title (struck through once agents no longer get it) with a time on its right,
/// and a secondary line under it — the session list's compact row — with Activity's dot before the
/// title when it has one.
struct WikiRowLabel: View {
    @Environment(\.l10n) private var l10n
    let title: String
    var time: String? = nil
    var detail: String? = nil
    var note: String? = nil
    var struck = false
    /// The mark a review mode applied it with: Auto or Unreviewed, in the lists' own badge.
    var mark: WikiTrust? = nil
    /// Activity's dot: whether the row came after the reader last looked.
    var dot: Color? = nil

    var body: some View {
        VStack(alignment: .leading, spacing: 3) {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                if let dot {
                    Text("●").font(.orbitMeta).foregroundStyle(dot)
                }
                Text(title)
                    .font(.orbitProse)
                    .strikethrough(struck)
                    .foregroundStyle(struck ? Color.secondary : Color.primary)
                    .lineLimit(1)
                if let mark {
                    WikiBadge(text: WikiCopy.trustLabel(mark, l10n: l10n), tone: WikiLogic.trustTone(mark))
                }
                Spacer(minLength: 8)
                if let time {
                    Text(time).font(.orbitLabel).foregroundStyle(Color.secondary).fixedSize()
                }
            }
            if let detail, !detail.isEmpty {
                Text(detail)
                    .font(.orbitListSubtitle)
                    .foregroundStyle(Color.secondary)
                    .lineLimit(1)
            }
            if let note, !note.isEmpty {
                Text(note)
                    .font(.orbitLabel)
                    .foregroundStyle(Color.secondary)
                    .lineLimit(1)
            }
        }
        .padding(.vertical, 2)
        .frame(maxWidth: .infinity, alignment: .leading)
        .contentShape(Rectangle())
    }
}

// MARK: - one entry

/// Where a press on an entry's page goes.
struct WikiEntryActions {
    var edit: () -> Void = {}
    var supersede: () -> Void = {}
    var retire: () -> Void = {}
    var copyLink: () -> Void = {}
    var openSession: (String) -> Void = { _ in }
    var openTask: (String) -> Void = { _ in }
    /// The owner's answers to what a review mode applied: Confirm, and Reject with its reason.
    var confirm: () -> Void = {}
    var reject: (WikiRejectReason) -> Void = { _ in }
}

/// One entry, as an inset-grouped page: the head (kind and topics, title, trust, anchor, pinned),
/// then Details, Sources, Anchors, Where it's used and History. Edit and the ⋯ menu (Supersede…,
/// Retire…, Copy link) are the bar's trailing controls.
struct WikiEntryPage: View {
    @Environment(\.l10n) private var l10n
    let detail: WikiEntryDetail
    var now: Date = Date()
    /// A session's title, when this client holds one; the row falls back to the id.
    var sessionTitle: (String) -> String? = { _ in nil }
    /// The title of the task or session a source cites, once its card has been read — the web draws
    /// those two as the conversation's own link cards; anything else is its word and its record.
    var sourceTitle: (WikiSource) -> String? = { _ in nil }
    var busy = false
    var actions = WikiEntryActions()

    private var entry: WikiEntry { detail.entry }

    var body: some View {
        #if os(macOS)
        MacWikiEntryDrawer(detail: detail, now: now, sessionTitle: sessionTitle, sourceTitle: sourceTitle,
                           busy: busy, actions: actions)
        #else
        phoneBody
        #endif
    }

    private var phoneBody: some View {
        List {
            Section { head }
            ForEach(WikiLogic.EntrySection.allCases, id: \.self) { section in
                self.section(section)
            }
        }
        .wikiEntryListStyle()
        .navigationTitle("")
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItemGroup(placement: .primaryAction) {
                Button(WikiCopy.edit(l10n), action: actions.edit)
                    .disabled(busy)
                OrbitMenu(align: .trailing, minWidth: 200) {
                    OrbitMenuSection {
                        OrbitMenuAction(WikiCopy.supersede(l10n), systemImage: "arrow.left.arrow.right", action: actions.supersede)
                        OrbitMenuAction(WikiCopy.retire(l10n), systemImage: "trash", role: .destructive, action: actions.retire)
                    }
                    OrbitMenuSection {
                        OrbitMenuAction(WikiCopy.copyLink(l10n), systemImage: "link", action: actions.copyLink)
                    }
                } label: { isOpen in
                    #if os(macOS)
                    MacMenuIconTrigger(systemImage: "ellipsis", isOpen: isOpen, size: 28, cornerRadius: 8)
                    #else
                    Image(systemName: "ellipsis")
                    #endif
                }
                .accessibilityLabel(l10n.t(OrbitL10n.Wiki.moreActions))
                .disabled(busy)
            }
        }
    }

    // MARK: head

    private var head: some View {
        VStack(alignment: .leading, spacing: 8) {
            kindLine
            Text(entry.displayTitle)
                .font(.title2.bold())
                .strikethrough(entry.isEnded)
                .fixedSize(horizontal: false, vertical: true)
                .textSelection(.enabled)
            chips
            // What a review mode applied: the owner's two answers under the head, then what its mark
            // means for agents (mock 18 ①③) — Edit and ⋯ stay in the bar.
            if WikiModeLogic.answerable(status: entry.status, trust: entry.trust) {
                answers
                    .padding(.top, 4)
            }
            if let banner = WikiModeLogic.banner(status: entry.status, trust: entry.trust, tainted: entry.tainted == true, l10n: l10n) {
                markBar(banner)
            }
        }
        .padding(.vertical, 4)
        .listRowBackground(Color.clear)
        .listRowInsets(EdgeInsets(top: 4, leading: 4, bottom: 4, trailing: 4))
    }

    /// The kind and the topics it is filed under, as the web drawer's first line says them.
    private var kindLine: some View {
        let kind = entry.kind.map({ WikiCopy.kindLabel($0, l10n: l10n) }) ?? ""
        let topics = (entry.topics ?? []).joined(separator: " · ")
        return HStack(spacing: 5) {
            Image(systemName: WikiGlyph.kind(entry.kind))
                .foregroundStyle(WikiGlyph.kindTone(entry.kind))
            Text(kind).fontWeight(.semibold)
            if !topics.isEmpty {
                Text("· \(topics)").foregroundStyle(.secondary).lineLimit(1)
            }
        }
        .font(.orbitLabel)
    }

    /// Trust, the anchor's last check, and whether it is pinned or rests on the web.
    private var chips: some View {
        HStack(spacing: 6) {
            if let trust = entry.trust, trust != .unknown {
                WikiBadge(text: WikiCopy.trustLabel(trust, l10n: l10n), tone: WikiLogic.trustTone(trust),
                          symbol: trust == .confirmed ? "checkmark" : nil)
            }
            if let mark = WikiLogic.anchorMark(state: entry.anchorState, checkedRef: entry.anchorCheckedRef, l10n: l10n) {
                WikiBadge(text: mark.word, tone: mark.tone,
                          symbol: mark.tone == .green ? "checkmark" : "exclamationmark.triangle")
            }
            if entry.pinned == true { WikiBadge(text: WikiCopy.pinned(l10n), tone: .muted) }
            if entry.tainted == true { WikiBadge(text: WikiCopy.webDerived(l10n), tone: .amber) }
        }
    }

    /// Confirm (for what agents are not sent yet) and Reject ▾, two large buttons side by side.
    private var answers: some View {
        HStack(spacing: 10) {
            if WikiModeLogic.canConfirm(status: entry.status, trust: entry.trust) {
                Button(action: actions.confirm) {
                    Label(WikiModeCopy.confirm(l10n), systemImage: "checkmark")
                        .frame(maxWidth: .infinity, minHeight: 32)
                }
                .buttonStyle(.borderedProminent)
            }
            OrbitMenu(align: .trailing, minWidth: 220) {
                // The four reasons, headed by where the reason goes (mock 18 ②).
                OrbitMenuSection(WikiModeCopy.rejectOnRecord(l10n)) {
                    for reason in WikiRejectReason.allCases {
                        OrbitMenuAction(WikiCopy.rejectReasonLabel(reason, l10n: l10n), role: .destructive) {
                            actions.reject(reason)
                        }
                    }
                }
            } label: { isOpen in
                HStack(spacing: 4) {
                    Text(WikiCopy.reject(l10n))
                    Image(systemName: "chevron.down").font(.orbitMeta.weight(.semibold))
                }
                .frame(maxWidth: .infinity, minHeight: 32)
                #if os(macOS)
                .foregroundStyle(OrbitTokens.Menu.dangerFg)
                .background(isOpen ? OrbitTokens.Menu.dangerHoverBg : OrbitTokens.Palette.bgBase,
                            in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
                .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
                    .strokeBorder(OrbitTokens.Menu.dangerFg.opacity(0.45), lineWidth: 1))
                #endif
            }
            #if os(iOS)
            .buttonStyle(.bordered)
            .tint(.red)
            #endif
        }
        .disabled(busy)
    }

    /// The bar under the head: the mark's word and what it means, then who checked it — the verdict the
    /// current revision was applied on, which the entry's read carries — and who applied it.
    private func markBar(_ banner: WikiModeLogic.Banner) -> some View {
        let current = detail.history.max { ($0.revision ?? 0) < ($1.revision ?? 0) }
        let verification = detail.verification
        let line = WikiModeLogic.checkedLine(verdict: verification?.verdict, model: verification?.model,
                                             evidence: verification?.evidence, tainted: entry.tainted == true,
                                             who: current.map { historyWord($0.authorKind) },
                                             when: current?.createdAt.flatMap { RelativeTime.format($0, now: now) }, l10n: l10n)
        return HStack(alignment: .top, spacing: 8) {
            Image(systemName: banner.tone == .amber ? "globe" : banner.tone == .green ? "checkmark.circle" : "info.circle")
                .foregroundStyle(WikiPalette.color(banner.tone))
            VStack(alignment: .leading, spacing: 3) {
                (Text(banner.lead).bold().foregroundColor(WikiPalette.color(banner.tone)) + Text(" · " + banner.text))
                    .font(.orbitLabel)
                    .fixedSize(horizontal: false, vertical: true)
                if !line.isEmpty {
                    Text(line)
                        .font(.orbitMeta)
                        .foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
            }
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(banner.tone == .amber ? AnyShapeStyle(wikiAmberWash)
                        : AnyShapeStyle(WikiPalette.color(banner.tone).opacity(banner.tone == .muted ? 0.08 : 0.12)),
                    in: RoundedRectangle(cornerRadius: 10))
    }

    /// Who wrote a revision, in the History section's own words.
    private func historyWord(_ kind: WikiAuthorKind?) -> String {
        switch kind {
        case .owner?:       return WikiCopy.historyConfirmedBy(l10n)
        case .maintenance?: return WikiCopy.historyMaintenance(l10n)
        case .system?:      return WikiCopy.historySystem(l10n)
        default:            return WikiCopy.historyProposedBy(l10n)
        }
    }

    // MARK: sections

    @ViewBuilder
    private func section(_ section: WikiLogic.EntrySection) -> some View {
        switch section {
        case .details:
            Section {
                let rows = WikiLogic.fieldRows(kind: entry.kind, fields: entry.fields, l10n: l10n)
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in fieldRow(row) }
            } header: {
                Text(section.title(l10n))
            }
        case .sources:
            Section {
                if detail.sources.isEmpty {
                    Text(WikiCopy.noSources(l10n)).font(.orbitLabel).foregroundStyle(.secondary)
                } else {
                    ForEach(detail.sources) { source in sourceRow(source) }
                }
            } header: {
                countedHeader(section.title(l10n), detail.sources.count)
            }
        case .anchors:
            Section {
                let anchors = entry.anchors ?? []
                if anchors.isEmpty {
                    Text(WikiCopy.noAnchors(l10n)).font(.orbitLabel).foregroundStyle(.secondary)
                } else {
                    ForEach(Array(anchors.enumerated()), id: \.offset) { _, anchor in anchorRow(anchor) }
                }
            } header: {
                countedHeader(section.title(l10n), entry.anchors?.count ?? 0)
            } footer: {
                // What re-checks the anchors, said only when there are some to re-check.
                if !(entry.anchors ?? []).isEmpty { Text(WikiCopy.anchorsNote(l10n)) }
            }
        case .whereUsed:
            Section {
                whereUsed
            } header: {
                Text(section.title(l10n))
            }
        case .history:
            Section {
                if detail.history.isEmpty {
                    Text(WikiCopy.noHistory(l10n)).font(.orbitLabel).foregroundStyle(.secondary)
                } else {
                    ForEach(Array(detail.history.enumerated()), id: \.offset) { index, revision in
                        historyRow(revision, next: index == 0 ? detail.history.dropFirst().first : nil)
                    }
                }
            } header: {
                Text(section.title(l10n))
            }
        }
    }

    private func countedHeader(_ title: String, _ count: Int) -> some View {
        HStack(spacing: 6) {
            Text(title)
            Text("\(count)").foregroundStyle(.secondary)
        }
    }

    /// One field: its label above the value, the way the web drawer draws it on a phone.
    private func fieldRow(_ row: WikiFieldRow) -> some View {
        VStack(alignment: .leading, spacing: 4) {
            Text(row.label)
                .font(.orbitLabel)
                .foregroundStyle(.secondary)
            ForEach(Array(row.lines.enumerated()), id: \.offset) { _, line in
                Text(line)
                    .font(.orbitProse)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
            }
        }
        .padding(.vertical, 2)
    }

    /// A source: the record it cites, and the quote it was cited for with whether the server found
    /// the quote in that record. A task or a session opens.
    private func sourceRow(_ source: WikiSource) -> some View {
        let opens = source.kind == .task || (source.kind == .turn && source.locator?["turnId"] != nil)
        let title = sourceTitle(source)
        return VStack(alignment: .leading, spacing: 6) {
            HStack(spacing: 6) {
                Image(systemName: WikiGlyph.source(source.kind))
                    .font(.orbitMeta)
                    .foregroundStyle(Color.accentColor)
                // A turn is shown as the session it is in when it names one, as the web's card does.
                Text(source.kind == .turn && opens ? OrbitLinkCopy.typeName(.session) : WikiLogic.sourceWord(source.kind, l10n: l10n))
                    .font(.orbitLabel.weight(.semibold))
                if title == nil {
                    Text(WikiLogic.sourceRef(source))
                        .font(.orbitMonoFine)
                        .foregroundStyle(.secondary)
                        .lineLimit(1)
                        .truncationMode(.middle)
                }
                Spacer(minLength: 0)
                if opens {
                    Image(systemName: "chevron.forward").font(.orbitMeta).foregroundStyle(.tertiary)
                }
            }
            if let title {
                Text(title)
                    .font(.orbitProse.weight(.semibold))
                    .foregroundStyle(opens ? Color.accentColor : Color.primary)
                    .lineLimit(3)
            }
            if let quote = source.quote, !quote.isEmpty {
                Text(quote)
                    .font(.orbitMono)
                    .fixedSize(horizontal: false, vertical: true)
                    .padding(8)
                    .frame(maxWidth: .infinity, alignment: .leading)
                    .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 8))
                Text(source.quoteVerified == true ? WikiCopy.quoteVerified(l10n) : WikiCopy.quoteUnverified(l10n))
                    .font(.orbitMeta.weight(.semibold))
                    .foregroundStyle(source.quoteVerified == true ? Color.green : Color.secondary)
                    .frame(maxWidth: .infinity, alignment: .trailing)
            }
        }
        .padding(.vertical, 2)
        .contentShape(Rectangle())
        .onTapGesture {
            guard let ref = source.ref else { return }
            if source.kind == .task { actions.openTask(ref) }
            if source.kind == .turn, opens { actions.openSession(ref) }
        }
    }

    /// An anchor: what it names, and its last check.
    private func anchorRow(_ anchor: WikiAnchor) -> some View {
        let mark = WikiLogic.anchorStateMark(anchor, l10n: l10n)
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "scope").font(.orbitMeta).foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 3) {
                Text(WikiLogic.anchorLabel(anchor))
                    .font(.orbitMono)
                    .fixedSize(horizontal: false, vertical: true)
                    .textSelection(.enabled)
                if WikiLogic.anchorDeferred(anchor) {
                    Text(WikiCopy.anchorDeferred(l10n)).font(.orbitLabel).foregroundStyle(.secondary)
                        .fixedSize(horizontal: false, vertical: true)
                }
                WikiMarkText(mark: mark)
            }
        }
    }

    /// Where it's used: how many sessions this week were handed it and how often it was fetched, then
    /// the sessions themselves.
    @ViewBuilder private var whereUsed: some View {
        // The push leaves an Unreviewed entry out, so the section says so first (mock 18 ①).
        if let note = WikiModeLogic.whereUsedNote(status: entry.status, trust: entry.trust, l10n: l10n) {
            Text(note).font(.orbitLabel).foregroundStyle(.secondary)
        }
        if detail.exposure.isEmpty {
            if WikiModeLogic.whereUsedNote(status: entry.status, trust: entry.trust, l10n: l10n) == nil {
                Text(WikiCopy.noUseYet(l10n)).font(.orbitLabel).foregroundStyle(.secondary)
            }
        } else {
            let pushed = Set(detail.exposure.filter { $0.channel == .push }.compactMap(\.sessionId)).count
            let fetched = detail.exposure.filter { $0.channel == .get }.count
            Text(WikiCopy.pushedTo(sessions: pushed, fetched: fetched, l10n: l10n))
                .font(.orbitSubtext)
            ForEach(Array(detail.exposure.prefix(3).enumerated()), id: \.offset) { _, row in
                exposureRow(row)
            }
        }
    }

    private func exposureRow(_ row: WikiExposure) -> some View {
        let id = row.sessionId
        let title = id.flatMap(sessionTitle) ?? id.map { "Session \($0.prefix(8))" } ?? "A session without an id"
        let how = row.channel == .push ? WikiCopy.pushedAtStart(l10n) : "wiki_get"
        let when = row.at.flatMap { RelativeTime.format($0, now: now) }
        return Button {
            if let id { actions.openSession(id) }
        } label: {
            HStack(alignment: .firstTextBaseline, spacing: 8) {
                VStack(alignment: .leading, spacing: 2) {
                    Text(title).font(.orbitProse).foregroundStyle(Color.primary).lineLimit(1)
                    Text([how, when].compactMap { $0 }.joined(separator: " · "))
                        .font(.orbitLabel)
                        .foregroundStyle(Color.secondary)
                }
                Spacer(minLength: 8)
                WikiBadge(text: row.channel == .push ? WikiCopy.pushedBadge(l10n) : WikiCopy.fetchedBadge(l10n),
                          tone: .muted)
            }
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
        .disabled(id == nil)
    }

    /// One revision: its number, who wrote it, and when — the newest with the way back to the one
    /// before it.
    private func historyRow(_ revision: WikiRevision, next: WikiRevision?) -> some View {
        let word: String
        switch revision.authorKind {
        case .owner?:       word = WikiCopy.historyConfirmedBy(l10n)
        case .maintenance?: word = WikiCopy.historyMaintenance(l10n)
        case .system?:      word = WikiCopy.historySystem(l10n)
        default:            word = WikiCopy.historyProposedBy(l10n)
        }
        let number = revision.revision ?? 0
        var meta = revision.createdAt.flatMap { RelativeTime.format($0, now: now) } ?? ""
        if let older = next?.revision {
            meta += " · " + WikiCopy.compareWith(older, l10n: l10n)
        }
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            Text(WikiCopy.revision(number, l10n: l10n))
                .font(.orbitMonoFine.weight(.semibold))
                .padding(.horizontal, 6).padding(.vertical, 2)
                .background(Color.primary.opacity(0.07), in: Capsule())
            VStack(alignment: .leading, spacing: 2) {
                Text(word).font(.orbitProse.weight(.semibold))
                if !meta.isEmpty {
                    Text(meta).font(.orbitLabel).foregroundStyle(.secondary)
                }
            }
        }
    }
}

// MARK: - Review

/// Where a press on Review goes.
struct WikiReviewActions {
    var decide: (WikiLogic.ReviewCard, WikiDecideAction, WikiRejectReason?) -> Void = { _, _, _ in }
    var edit: (WikiLogic.ReviewCard) -> Void = { _ in }
    var openSession: (String) -> Void = { _ in }
    /// A challenge's Amend: the owner's version of the entry it names.
    var amend: (WikiLogic.ReviewCard) -> Void = { _ in }
    /// A challenge's Retire…: the entry page's own Retire… dialog, the challenge's reason filled in. The card never
    /// retires the entry straight from the press.
    var retire: (WikiLogic.ReviewCard) -> Void = { _ in }
}

/// Review: the proposals waiting for the owner, one card at a time with its position ("1 of 3"),
/// filtered by the tabs, and what applies without asking under them. A card's answers stack full
/// width with Accept on top — the approval cards' own `ApprovalActions`, the owner's call
/// (2026-09-25): the same component in the same order on every client.
struct WikiReviewPage: View {
    @Environment(\.l10n) private var l10n
    let cards: [WikiLogic.ReviewCard]
    /// The space's review mode, which decides what the Auto-accept card says still asks.
    var mode: WikiReviewMode = .manual
    /// The entry a card names, once it has been read.
    var entry: (String) -> WikiEntry? = { _ in nil }
    var now: Date = Date()
    var busy = false
    var actions = WikiReviewActions()

    @State private var tab: WikiLogic.ReviewTab = .all
    /// Kept across a decision and a tab change, and clamped to the queue that is there — the web
    /// phone pager's rule — rather than sent back to the first card.
    @State private var index = 0

    private var shown: [WikiLogic.ReviewCard] { WikiLogic.cards(cards, in: tab) }

    /// The page's content, which a card that takes another's place is shown from the top of.
    private static let top = "wiki-review-top"

    /// The card on show, by id.
    private var shownCardID: String? {
        let visible = shown
        return WikiLogic.clampedIndex(index, count: visible.count).map { visible[$0].id }
    }

    var body: some View {
        #if os(macOS)
        MacWikiReviewPage(cards: cards, mode: mode, entry: entry, now: now, busy: busy, actions: actions)
        #else
        phoneBody
        #endif
    }

    private var phoneBody: some View {
        ScrollViewReader { proxy in
            ScrollView {
                VStack(alignment: .leading, spacing: 14) {
                    Picker(WikiCopy.reviewTitle(l10n), selection: $tab) {
                        ForEach(WikiLogic.ReviewTab.allCases, id: \.self) { tab in
                            Text(WikiLogic.tabLabel(tab, cards: cards, l10n: l10n)).tag(tab)
                        }
                    }
                    .pickerStyle(.segmented)
                    .labelsHidden()

                    let visible = shown
                    if let at = WikiLogic.clampedIndex(index, count: visible.count) {
                        if visible.count > 1 { pager(at: at, count: visible.count) }
                        WikiReviewCard(card: visible[at], entry: namedEntry(visible[at]), now: now,
                                       busy: busy, actions: actions)
                            .id(visible[at].id)
                    } else {
                        Text(WikiCopy.noReview(l10n))
                            .font(.orbitSubtext)
                            .foregroundStyle(.secondary)
                            .frame(maxWidth: .infinity, alignment: .center)
                            .padding(.vertical, 28)
                    }
                    autoAccept
                }
                .padding(16)
                .id(Self.top)
            }
            // When the card on show changes (an answer took it away, or Previous, Next or a tab moved on), the next
            // one shows from its head and its reason, not at the scroll the last one was answered at. Its answers are
            // then a scroll away, never under the finger that just pressed (owner, 2026-11-07,
            // docs/mocks/wiki-challenge-answers D4).
            .onChange(of: shownCardID) { _, _ in proxy.scrollTo(Self.top, anchor: .top) }
        }
        .navigationTitle(WikiCopy.reviewTitle(l10n))
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .toolbar {
            ToolbarItem(placement: .principal) { titleBlock }
        }
    }

    /// The entry an op is about — an amend's, a supersede's or a retire's target; an add names none.
    private func namedEntry(_ card: WikiLogic.ReviewCard) -> WikiEntry? {
        card.op.entryId.flatMap(entry)
    }

    /// "Review" over how many proposals from how many sessions, and how old the oldest is.
    private var titleBlock: some View {
        let subtitle: String
        if cards.isEmpty {
            subtitle = WikiCopy.noReview(l10n)
        } else {
            var line = WikiCopy.proposalsFrom(cards.count, sessions: WikiLogic.proposingSessions(cards), l10n: l10n)
            if let oldest = WikiLogic.oldestProposal(cards), let ago = RelativeTime.format(oldest, now: now) {
                line += " · " + WikiCopy.oldest(ago, l10n: l10n)
            }
            subtitle = line
        }
        return VStack(spacing: 1) {
            Text(WikiCopy.reviewTitle(l10n)).font(.headline)
            Text(subtitle).font(.caption2).foregroundStyle(.secondary).lineLimit(1)
        }
    }

    /// One card at a time: where this one is in the queue, and the way to the ones either side.
    private func pager(at: Int, count: Int) -> some View {
        HStack {
            Button {
                index = max(0, at - 1)
            } label: {
                Label(WikiCopy.previous(l10n), systemImage: "chevron.backward")
            }
            .disabled(at == 0)
            Spacer()
            Text(WikiCopy.ofCount(at + 1, count, l10n: l10n))
                .font(.orbitLabel.weight(.semibold).monospacedDigit())
                .foregroundStyle(.secondary)
            Spacer()
            Button {
                index = min(count - 1, at + 1)
            } label: {
                Label(WikiCopy.next(l10n), systemImage: "chevron.forward")
                    .labelStyle(WikiTrailingIconLabelStyle())
            }
            .disabled(at >= count - 1)
        }
        .font(.orbitLabel)
        .buttonStyle(.borderless)
    }

    /// What applies without asking, and what always asks.
    private var autoAccept: some View {
        VStack(alignment: .leading, spacing: 10) {
            Text(WikiCopy.autoAccept(l10n)).font(.orbitSubtext.weight(.bold))
            Text(WikiCopy.autoAcceptHint(l10n)).font(.orbitLabel).foregroundStyle(.secondary)
            autoRow(WikiCopy.reinforce(l10n), WikiCopy.reinforceNote(l10n))
            autoRow(WikiCopy.challenge(l10n), WikiCopy.challengeNote(l10n))
            (Text(WikiCopy.alwaysAsks(l10n)).bold() + Text(" · " + WikiCopy.alwaysAsksNoteIn(mode, l10n: l10n)))
                .font(.orbitLabel)
                .padding(10)
                .frame(maxWidth: .infinity, alignment: .leading)
                .background(Color.primary.opacity(0.05), in: RoundedRectangle(cornerRadius: 10))
        }
        .padding(14)
        .background(Color.primary.opacity(0.035), in: RoundedRectangle(cornerRadius: 14))
    }

    private func autoRow(_ title: String, _ note: String) -> some View {
        HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "checkmark").font(.orbitLabel.weight(.semibold)).foregroundStyle(.green)
            VStack(alignment: .leading, spacing: 1) {
                Text(title).font(.orbitSubtext.weight(.semibold))
                Text(note).font(.orbitLabel).foregroundStyle(.secondary)
            }
        }
    }
}

/// One pending proposal: what it is and who proposed it, the warning a web-derived one carries, its
/// title and content, what it cites and stands on, what it resembles, and the answers.
struct WikiReviewCard: View {
    @Environment(\.l10n) private var l10n
    let card: WikiLogic.ReviewCard
    let entry: WikiEntry?
    var now: Date = Date()
    var busy = false
    var actions = WikiReviewActions()

    private var op: WikiChangesetOp { card.op }
    private var isRetire: Bool { op.op == .retire }
    /// A challenge is answered about the entry it names: Keep, Amend… or Retire….
    private var isChallenge: Bool { op.op == .challenge }
    private var tainted: Bool { op.tainted == true }

    var body: some View {
        VStack(alignment: .leading, spacing: 12) {
            head
            if isChallenge { challengeLine }
            if op.spotCheck == true { spotCheckLine }
            if tainted { webDerivedWarning }
            Text(isRetire ? "Retire “\(WikiLogic.cardTitle(card, entry: entry, l10n: l10n))”"
                          : WikiLogic.cardTitle(card, entry: entry, l10n: l10n))
                .font(.title3.bold())
                .fixedSize(horizontal: false, vertical: true)
            if isRetire { retireFields } else { content }
            if isChallenge {
                labelled(WikiCopy.afterLabel(l10n),
                         texts: WikiModeLogic.challengeAfter(kind: WikiLogic.cardKind(card, entry: entry), l10n: l10n).map(afterText))
            }
            ApprovalActions {
                if isRetire {
                    Button { actions.decide(card, .accept, nil) } label: {
                        Text(WikiCopy.reviewRetire(l10n)).approvalActionLabel()
                    }
                    .buttonStyle(.borderedProminent)
                    Button { actions.decide(card, .reject, .notTrue) } label: {
                        Text(WikiCopy.keep(l10n)).approvalActionLabel()
                    }
                    .buttonStyle(.bordered)
                } else if isChallenge {
                    // Each answer says what becomes of the entry, and none is filled: a challenge proposes no answer
                    // to accept (owner, 2026-11-07, docs/mocks/wiki-challenge-answers D1, D2). Amend… only for a kind
                    // that can be amended (D5); Retire… asks first, in the entry page's own dialog (D3).
                    Button { actions.decide(card, .reconfirm, nil) } label: {
                        Text(WikiModeCopy.reconfirm(l10n)).approvalActionLabel()
                    }
                    .buttonStyle(.bordered)
                    if WikiModeLogic.amendable(WikiLogic.cardKind(card, entry: entry)) {
                        Button { actions.amend(card) } label: {
                            Text(WikiModeCopy.amendAnswer(l10n)).approvalActionLabel()
                        }
                        .buttonStyle(.bordered)
                        .disabled(entry == nil)
                    }
                    Button(role: .destructive) { actions.retire(card) } label: {
                        Text(WikiModeCopy.retireAnswer(l10n)).approvalActionLabel()
                            #if os(macOS)
                            // macOS draws a bordered button's destructive role in the plain label colour; the
                            // answer that cannot be undone is red on every client (owner, 2026-11-07).
                            .foregroundStyle(.red)
                            #endif
                    }
                    .buttonStyle(.bordered)
                } else {
                    Button { actions.decide(card, .accept, nil) } label: {
                        Text(WikiCopy.accept(l10n)).approvalActionLabel()
                    }
                    .buttonStyle(.borderedProminent)
                    Button { actions.edit(card) } label: {
                        Text(WikiCopy.reviewEdit(l10n)).approvalActionLabel()
                    }
                    .buttonStyle(.bordered)
                    OrbitMenu(align: .trailing, minWidth: 220) {
                        // The four reasons, headed by where the reason goes (mock 09 ③).
                        OrbitMenuSection(WikiCopy.rejectReasonFoot(l10n)) {
                            for reason in WikiRejectReason.allCases {
                                OrbitMenuAction(WikiCopy.rejectReasonLabel(reason, l10n: l10n), role: .destructive) {
                                    actions.decide(card, .reject, reason)
                                }
                            }
                        }
                    } label: { isOpen in
                        HStack(spacing: 4) {
                            Text(WikiCopy.reject(l10n))
                            Image(systemName: "chevron.down").font(.orbitMeta.weight(.semibold))
                        }
                        .approvalActionLabel()
                        #if os(macOS)
                        .foregroundStyle(OrbitTokens.Palette.text1)
                        .padding(.horizontal, 12)
                        .frame(minHeight: 30)
                        .background(isOpen ? OrbitTokens.Palette.bgHover : OrbitTokens.Palette.bgBase,
                                    in: RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous))
                        .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.card, style: .continuous)
                            .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
                        #endif
                    }
                    #if os(iOS)
                    .buttonStyle(.bordered)
                    #endif
                }
            }
            .disabled(busy)
            if isChallenge {
                Text(WikiModeCopy.challengeWaits(l10n))
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
            } else if !isRetire {
                Text(tainted ? WikiCopy.webDerivedNote(l10n) : WikiCopy.acceptNote(l10n))
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
            }
        }
        .padding(14)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(Color.primary.opacity(0.035), in: RoundedRectangle(cornerRadius: 14))
        .overlay { RoundedRectangle(cornerRadius: 14).strokeBorder(Color.primary.opacity(0.08)) }
    }

    /// The op's chip and the kind, then who proposed it and when.
    private var head: some View {
        let kind = WikiLogic.cardKind(card, entry: entry).map({ WikiCopy.kindLabel($0, l10n: l10n) }) ?? ""
        let when = card.changeset.createdAt.flatMap { RelativeTime.format($0, now: now) }
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(WikiLogic.cardChip(op.op, l10n: l10n))
                    .font(.orbitMonoFine.weight(.bold))
                    .padding(.horizontal, 6).padding(.vertical, 2)
                    .foregroundStyle(Color.accentColor)
                    .background(Color.accentColor.opacity(0.12), in: RoundedRectangle(cornerRadius: 4))
                Text(kind.isEmpty ? WikiCopy.entryWord(l10n) : kind).font(.orbitLabel.weight(.semibold))
            }
            HStack(spacing: 4) {
                Text(WikiCopy.proposedBy(l10n)).foregroundStyle(.secondary)
                if let session = card.changeset.sessionId {
                    Button(WikiLogic.proposedBy(card.changeset, l10n: l10n)) { actions.openSession(session) }
                        .buttonStyle(.borderless)
                        .lineLimit(1)
                } else {
                    Text(WikiLogic.proposedBy(card.changeset, l10n: l10n)).foregroundStyle(.secondary)
                }
                if let when { Text("· \(when)").foregroundStyle(.secondary) }
            }
            .font(.orbitLabel)
        }
    }

    /// What a challenge is about, in the amber a Web-derived card wears: each anchor that broke — path,
    /// symbol or commit, changed or missing — and the commit of main it was checked on; a challenge
    /// about something else says its own reason.
    private var challengeLine: some View {
        let broken = WikiModeLogic.brokenAnchors(entry?.anchors, l10n: l10n)
        let ref = WikiModeLogic.challengeRef(entry?.anchors)
        var text = Text("")
        if broken.isEmpty {
            text = Text(WikiModeCopy.challenged(l10n)).bold()
                + Text(" · " + (op.payload?["reason"]?.stringValue ?? WikiModeCopy.challengeWaits(l10n)))
        } else {
            for (index, anchor) in broken.enumerated() {
                if index > 0 { text = text + Text("; ") }
                text = text + Text(anchor.state == .changed ? l10n.t(OrbitL10n.Wiki.anchorChanged) : l10n.t(OrbitL10n.Wiki.anchorMissing)).bold() + Text(" · " + anchor.label)
            }
            if let ref { text = text + Text(" · " + WikiModeCopy.checkedOnMain(ref, l10n: l10n)).foregroundColor(.secondary) }
        }
        return HStack(alignment: .firstTextBaseline, spacing: 8) {
            Image(systemName: "scope").foregroundStyle(.orange)
            text
                .font(.orbitLabel)
                .fixedSize(horizontal: false, vertical: true)
        }
        .padding(10)
        .frame(maxWidth: .infinity, alignment: .leading)
        .background(wikiAmberWash, in: RoundedRectangle(cornerRadius: 10))
    }

    /// A spot check: already applied, and what each answer does to it.
    private var spotCheckLine: some View {
        (Text(WikiCopy.spotCheckLabel(l10n)).bold() + Text(" · " + WikiCopy.spotCheckNote(op.op, l10n: l10n)))
            .font(.orbitLabel)
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(Color.accentColor.opacity(0.10), in: RoundedRectangle(cornerRadius: 10))
    }

    private var webDerivedWarning: some View {
        (Text(WikiCopy.webDerived(l10n)).bold() + Text(" · " + WikiCopy.webDerivedWarning(l10n)))
            .font(.orbitLabel)
            .padding(10)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(wikiAmberWash, in: RoundedRectangle(cornerRadius: 10))
    }

    /// A retire: why, what backs it, and what happens after.
    private var retireFields: some View {
        VStack(alignment: .leading, spacing: 10) {
            labelled(WikiCopy.reasonLabel(l10n), [op.payload?["reason"]?.stringValue ?? "—"])
            labelled(WikiCopy.evidenceLabel(l10n), sourceLines.isEmpty ? ["—"] : sourceLines)
            labelled(WikiCopy.afterLabel(l10n), [WikiCopy.afterRetire(l10n)])
        }
    }

    /// Anything else: an amendment's diff, or the proposal's fields; then its sources, anchors and
    /// the entries it resembles.
    private var content: some View {
        VStack(alignment: .leading, spacing: 10) {
            let hunks = WikiLogic.changesDiff(before: entryContent, changes: op.payload?["changes"], l10n: l10n)
            if !hunks.isEmpty {
                ForEach(Array(hunks.enumerated()), id: \.offset) { _, hunk in diff(hunk) }
            } else {
                let fields = op.payload?["entry"]?["fields"] ?? entry?.fields
                let rows = WikiLogic.fieldRows(kind: WikiLogic.cardKind(card, entry: entry), fields: fields, l10n: l10n)
                ForEach(Array(rows.enumerated()), id: \.offset) { _, row in labelled(row.label, row.lines) }
            }
            labelled(WikiCopy.sources(l10n), sourceLines.isEmpty ? ["—"] : sourceLines)
            labelled(WikiCopy.anchors(l10n), anchorLines.isEmpty ? ["—"] : anchorLines, mono: true)
            similar
        }
    }

    /// The named entry's current content, as a diff reads its "before".
    private var entryContent: JSONValue? {
        guard let entry else { return nil }
        var object: [String: JSONValue] = [:]
        if let title = entry.title { object["title"] = .string(title) }
        if let summary = entry.summary { object["summary"] = .string(summary) }
        if let fields = entry.fields { object["fields"] = fields }
        if let topics = entry.topics { object["topics"] = .array(topics.map(JSONValue.string)) }
        if let aliases = entry.aliases { object["aliases"] = .array(aliases.map(JSONValue.string)) }
        if let anchors = entry.anchors, let data = try? JSONEncoder().encode(anchors),
           let value = try? JSONDecoder().decode(JSONValue.self, from: data) {
            object["anchors"] = value
        }
        return .object(object)
    }

    /// The quotes the proposal cites, each the way the web lists it — the quote, then that it has not
    /// been checked yet (the check happens when the proposal is recorded, not on this read).
    private var sourceLines: [String] {
        guard case .array(let sources)? = op.payload?["sources"] else { return [] }
        return sources.compactMap { source in
            let word = WikiLogic.sourceWord(source["kind"]?.stringValue.flatMap(WikiSourceKind.init(rawValue:)), l10n: l10n)
            guard let quote = source["quote"]?.stringValue, !quote.isEmpty else { return word.isEmpty ? nil : word }
            return "“\(quote)” — \(word) · \(WikiCopy.quoteUnverified(l10n))"
        }
    }

    /// The draft's anchors, or the ones the named entry already stands on.
    private var anchorLines: [String] {
        WikiLogic.reviewAnchorLines(draft: op.payload?["entry"], fallback: entry?.anchors)
    }

    /// What the proposal resembles, and the note that says none.
    private var similar: some View {
        let matches = op.similar ?? []
        return VStack(alignment: .leading, spacing: 4) {
            HStack(spacing: 6) {
                Text(WikiCopy.similarEntries(l10n)).font(.orbitLabel.weight(.semibold))
                if matches.isEmpty {
                    Text(WikiCopy.similarNone(l10n)).font(.orbitLabel).foregroundStyle(.secondary)
                }
            }
            ForEach(matches) { match in
                Text([match.title ?? match.id, match.kind.map({ WikiCopy.kindLabel($0, l10n: l10n) }) ?? ""]
                        .filter { !$0.isEmpty }.joined(separator: " · "))
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
            }
        }
    }

    private func labelled(_ label: String, _ lines: [String], mono: Bool = false) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label).font(.orbitLabel).foregroundStyle(.secondary)
            ForEach(Array(lines.enumerated()), id: \.offset) { _, line in
                // The dash that says "none" is a word, not code, whatever the row holds.
                Text(line)
                    .font(mono && line != "—" ? .orbitMono : .orbitProse)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    /// A row whose lines carry their own emphasis: a challenge's After row.
    private func labelled(_ label: String, texts: [Text]) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(label).font(.orbitLabel).foregroundStyle(.secondary)
            ForEach(Array(texts.enumerated()), id: \.offset) { _, text in
                text
                    .font(.orbitProse)
                    .fixedSize(horizontal: false, vertical: true)
            }
        }
    }

    /// `Keep · Agents get this entry again…`: the answer's word in bold, Retire's in red, then what it does.
    private func afterText(_ line: WikiModeLogic.AfterLine) -> Text {
        Text(line.answer).bold().foregroundColor(line.destructive ? Color.red : nil) + Text(" · " + line.effect)
    }

    /// One field's red and green lines.
    private func diff(_ hunk: WikiDiffHunk) -> some View {
        VStack(alignment: .leading, spacing: 3) {
            Text(hunk.label).font(.orbitLabel).foregroundStyle(.secondary)
            VStack(alignment: .leading, spacing: 0) {
                ForEach(Array(hunk.lines.enumerated()), id: \.offset) { _, line in
                    Text("\(line.sign.rawValue) \(line.text)")
                        .font(.orbitDiffLine)
                        .fixedSize(horizontal: false, vertical: true)
                        .padding(.horizontal, 8).padding(.vertical, 3)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .background((line.sign == .added ? Color.green : Color.red).opacity(0.12))
                }
            }
            .clipShape(RoundedRectangle(cornerRadius: 8))
        }
    }
}

// MARK: - marks

/// A toned capsule: a trust, an anchor's check, pinned.
struct WikiBadge: View {
    let text: String
    let tone: WikiTone
    var symbol: String? = nil

    var body: some View {
        HStack(spacing: 3) {
            if let symbol { Image(systemName: symbol).font(.orbitMeta.weight(.bold)) }
            Text(text).font(.orbitMeta.weight(.semibold)).lineLimit(1)
        }
        .padding(.horizontal, 7)
        .padding(.vertical, 2)
        // The owner's badge is the dark one, in either appearance: the label colour behind the page's.
        .foregroundStyle(tone == .owner ? AnyShapeStyle(.background) : AnyShapeStyle(WikiPalette.color(tone)))
        .background(tone == .owner ? Color.primary : WikiPalette.color(tone).opacity(0.14), in: Capsule())
        .fixedSize()
    }
}

/// An anchor's state as a line of its own: the mark's word in its tone.
private struct WikiMarkText: View {
    let mark: WikiAnchorMark

    var body: some View {
        HStack(spacing: 3) {
            if mark.tone == .green { Image(systemName: "checkmark").font(.orbitMeta.weight(.bold)) }
            Text(mark.word).font(.orbitMeta.weight(.semibold))
        }
        .foregroundStyle(WikiPalette.color(mark.tone))
    }
}

enum WikiPalette {
    static func color(_ tone: WikiTone) -> Color {
        switch tone {
        case .owner: return .primary
        case .blue:  return .accentColor
        case .muted: return .secondary
        case .green: return .green
        case .amber: return .orange
        case .red:   return .red
        }
    }
}

enum WikiGlyph {
    /// A kind's glyph: the web's kind icons, in SF Symbols.
    static func kind(_ kind: WikiEntryKind?) -> String {
        switch kind {
        case .principle?:  return "pin"
        case .convention?: return "ruler"
        case .decision?:   return "signpost.right"
        case .pitfall?:    return "exclamationmark.triangle"
        case .recipe?:     return "list.number"
        case .concept?:    return "book"
        default:           return "doc.text"
        }
    }

    static func kindTone(_ kind: WikiEntryKind?) -> Color {
        kind == .pitfall ? .orange : .secondary
    }

    static func source(_ kind: WikiSourceKind?) -> String {
        switch kind {
        case .turn?:         return "bubble.left"
        case .task?:         return "checkmark.square"
        case .commit?:       return "arrow.triangle.branch"
        case .mergeReceipt?: return "arrow.triangle.merge"
        case .toolCall?:     return "wrench.and.screwdriver"
        default:             return "doc.text"
        }
    }
}

/// A decision's date as the day it was decided (`9/25`), the way the lists date things older than a
/// week — a decision log is read by day, not by hours ago.
enum WikiDate {
    static func monthDay(_ iso: String) -> String? {
        guard let date = RelativeTime.parse(iso) else { return nil }
        let parts = Calendar(identifier: .gregorian).dateComponents(in: TimeZone.current, from: date)
        guard let month = parts.month, let day = parts.day else { return nil }
        return "\(month)/\(day)"
    }
}

/// A label with its icon after the title: `Next ›`.
private struct WikiTrailingIconLabelStyle: LabelStyle {
    func makeBody(configuration: Configuration) -> some View {
        HStack(spacing: 4) {
            configuration.title
            configuration.icon
        }
    }
}

/// Where the status line's two links lead: the line opens them itself (`openURL` on the header).
let wikiStatusSettingsURL = URL(string: "orbit-wiki-status://settings")!
let wikiStatusRunURL = URL(string: "orbit-wiki-status://run")!

/// The status line under the title (mocks 12 ①, ④), one wrapping text: each part behind its `·`, amber
/// while a maintenance run waits and red when it broke — the dot before the words, as the session list's
/// status dots are — a green ✓ after a run that succeeded, and Set up and View run as links in the tint.
/// The parts are `WikiHealthLogic`'s, which the web's status row draws too; a phone has no spinner, as
/// mock 12 has none.
func wikiStatusText(_ parts: [WikiStatusPart]) -> AttributedString {
    typealias Colour = AttributeScopes.SwiftUIAttributes.ForegroundColorAttribute
    var line = AttributedString()
    for (index, part) in parts.enumerated() {
        if index > 0 { line += AttributedString(" · ") }
        let colour = wikiStatusColour(part.tone)
        // No-break spaces keep the dot on the line of the words it colours, and the ✓ on the line of the
        // success it marks: a wrapped line never ends on a lone dot or starts with a lone check.
        if part.mark == .dot {
            var dot = AttributedString("●\u{00A0}")
            if let colour { dot[Colour.self] = colour }
            line += dot
        }
        var words = AttributedString(part.text)
        if let colour { words[Colour.self] = colour }
        if part.strong { words[AttributeScopes.SwiftUIAttributes.FontAttribute.self] = Font.orbitLabel.weight(.semibold) }
        switch part.link {
        case .settings: words.link = wikiStatusSettingsURL
        case .run: words.link = wikiStatusRunURL
        case .none: break
        }
        line += words
        if part.mark == .check {
            var check = AttributedString("\u{00A0}✓")
            check[Colour.self] = Color.green
            line += check
        }
    }
    return line
}

/// A part's colour: amber while a run waits, red when it broke, grey when muted — the folder tier's words stay grey
/// though they lead to Settings; the line's own colour otherwise.
private func wikiStatusColour(_ tone: WikiStatusPart.Tone) -> Color? {
    switch tone {
    case .warn: return Color.orange
    case .error: return Color.red
    case .muted: return Color.secondary
    case .plain: return nil
    }
}

/// The amber wash the needs-you bar wears — stronger in dark mode, where 12% all but disappears.
#if os(iOS)
let wikiAmberWash = Color(uiColor: UIColor { trait in
    UIColor.systemOrange.withAlphaComponent(trait.userInterfaceStyle == .dark ? 0.20 : 0.12)
})
#else
let wikiAmberWash = Color.orange.opacity(0.14)
#endif

/// The bar's way into Activity (design §12.3.2): the history mark, with the drawer's orange number in its
/// corner — what waits on the owner across every space — and nothing at zero.
struct WikiActivityGlyph: View {
    let waiting: Int

    var body: some View {
        Image(systemName: "clock.arrow.circlepath")
            .overlay(alignment: .topTrailing) {
                if waiting > 0 {
                    WikiWaitingBadge(count: waiting)
                        .offset(x: 8, y: -7)
                }
            }
    }
}

/// What waits on the owner, as an amber number: the Activity mark's corner and the end of a space's menu row.
struct WikiWaitingBadge: View {
    let count: Int

    var body: some View {
        Text("\(count)")
            .font(.orbitMeta.weight(.semibold).monospacedDigit())
            .foregroundStyle(.white)
            .padding(.horizontal, 4)
            .frame(minWidth: 16, minHeight: 16)
            .background(Color.orange, in: Capsule())
            .fixedSize()
    }
}

/// The bar's way to the space's public link (share-links §10): a globe, green while the space has a
/// link open — the colour the web head's `Shared · Live` pill and a task's or project's menu wear.
struct WikiShareGlyph: View {
    let live: Bool

    var body: some View {
        if live {
            Image(systemName: "globe").foregroundStyle(Color.green)
        } else {
            Image(systemName: "globe")
        }
    }
}

private extension View {
    /// Grouped cards on iOS, the platform's inset list on macOS — the project page's shape.
    @ViewBuilder func wikiEntryListStyle() -> some View {
        #if os(iOS)
        self.listStyle(.insetGrouped)
        #else
        self.listStyle(.inset)
        #endif
    }
}
