import SwiftUI
import OrbitKit

// The Wiki section's screens: each reads `AppModel.wiki`, mounts one of `WikiView.swift`'s pages over
// what it read, and decides where a press goes — pushed onto the section's stack on a phone, selected
// into the detail pane on the three-column shells. The pages themselves know neither.

/// The Wiki section's home (design §12.3.1): the content of the space the reader opened — on a phone the
/// section's root, on the three-column shells the detail pane's whenever nothing is opened over it, beside the
/// directory column. Its head is drawn at once from the spaces list the drawer has read; its line and documents
/// once the home's own reads are in, the plan's read beside them.
struct WikiHomeView: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    /// How rows navigate: the three-column shells select, the compact stack pushes.
    var rowNavigation: SessionRowNavigation = .selection

    @State private var contentsShown = false
    /// When the reader last looked, read as the home opens, before its look moves it: what the dots mark.
    @State private var seen: Double?
    /// The Share panel, and the space's public link as last read or saved — what the bar's globe says.
    @State private var sharing = false
    @State private var shareRead: ShareLinkRead?
    /// The setup card's Set up…: the sheet opens where the reader is (mock 41 ⑤).
    @State private var settingUp = false
    /// Why the setup card's Draft plan was refused.
    @State private var draftRefusal: String?

    var body: some View {
        if let wiki = model.wiki {
            Group {
                if let space = wiki.currentSpace {
                    // Until the home's first read for this space is in, the line and the documents are grey bars.
                    let loading = wiki.homeLoading
                    // A minute's clock: the setup card says how long ago a run started.
                    TimelineView(.periodic(from: .now, by: 60)) { context in
                        WikiHomePage(space: space, spaces: wiki.spaces, principles: WikiLogic.principles(wiki.principles),
                                     line: WikiLogic.homeLine(docs: wiki.docsDirectory, articles: wiki.directory, loading: loading, l10n: l10n),
                                     documents: WikiLogic.homeDocuments(docs: wiki.docsDirectory, articles: wiki.directory,
                                                                        loading: loading, seen: seen, l10n: l10n),
                                     start: startCard(wiki, space: space, now: context.date), busy: wiki.busy,
                                     seen: seen, failed: loading && wiki.homeState.lastLoadFailed, waiting: wiki.currentSpaceWaiting,
                                     shareLive: shareRead?.link.map { $0.state != .ended } ?? false,
                                     besideContents: rowNavigation == .selection, actions: actions(wiki))
                    }
                } else {
                    WikiHomePlaceholder(wiki: wiki, state: wiki.spacesState) { await wiki.loadSpaces() }
                }
            }
            // The space on screen, read and looked at: as the home opens, and again when another is picked.
            .task(id: wiki.currentSpace?.slug) {
                guard let slug = wiki.currentSpace?.slug else {
                    // Opened before the drawer read the spaces: the head waits for them, then this runs again.
                    await wiki.loadSpaces()
                    return
                }
                // What came after the reader's last look is new, and this look moves the stamp (design §12.3.2,
                // the web home's `readWikiSeen`, then `moveWikiSeen`).
                seen = wiki.seen(slug)
                wiki.moveSeen(slug)
                await load(wiki)
            }
            .refreshable { await load(wiki) }
            .sheet(isPresented: $contentsShown) {
                WikiContentsScreen(at: .home) { pick in go(pick) }
            }
            // The space's public link: read as each space opens, so the globe says whether it has one.
            .task(id: wiki.currentSpace?.id) { shareRead = await readShareLink(wiki.currentSpace?.id) }
            .sheet(isPresented: $sharing) {
                if let baseURL = model.baseURL, let space = wiki.currentSpace {
                    ShareSheet(kind: .wiki, rootID: space.id, baseURL: baseURL, tokenStore: model.tokenStore) {
                        shareRead = $0
                    }
                }
            }
            // The setup card says where the plan's job stands, and no event says when one starts.
            .task(id: WikiPlanLogic.jobUnderWay(wiki.plan)) {
                while !Task.isCancelled, WikiPlanLogic.jobUnderWay(wiki.plan) {
                    await VisibilityGate.app.pause(30)   // a job under way, and the app seen
                    await wiki.loadPlan()
                }
            }
            .sheet(isPresented: $settingUp) {
                if let space = wiki.currentSpace { WikiSetUpSheet(wiki: wiki, space: space) }
            }
            .alert(WikiCopy.planDraftFailed(l10n), isPresented: Binding(get: { draftRefusal != nil }, set: { if !$0 { draftRefusal = nil } })) {
                Button(l10n.t(OrbitL10n.Common.ok), role: .cancel) { draftRefusal = nil }
            } message: {
                Text(draftRefusal ?? "")
            }
        } else {
            ProgressView()
        }
    }

    /// The setup card of a space, read from its plan as Activity reads it (`WikiStartCard.tsx`); nil until the plan is in.
    private func startCard(_ wiki: WikiModel, space: WikiSpace, now: Date) -> WikiStartLogic.Card? {
        guard let plan = wiki.plan else { return nil }
        let maintenance = space.settings?.maintenance ?? .default
        return WikiStartLogic.card(plan, context: WikiStartLogic.Context(
            now: now, maintenance: maintenance.enabled,
            readsFrom: model.wikiWorkspaceLabel(maintenance.workspaceId),
            runnerOnline: model.wikiMaintenanceRunnerOnline(of: space), directory: wiki.docsDirectory), l10n: l10n)
    }

    /// What a step of the setup card offers: what the owner has to do is done from here — the form opens where they are,
    /// a draft is asked for on the spot — and only the plan, which has to be read before it is confirmed, is another page.
    private func act(_ to: WikiStartLogic.ActionTo, _ wiki: WikiModel) {
        switch to {
        case .setUp:   settingUp = true
        case .draft:   Task { await draft(wiki) }
        case .plan:    go(.plan)
        case .runners: if let runner = model.wikiMaintenanceRunnerID { model.route(to: .runner(runner)) }
        // Only the first card offers it, and that card has its own page.
        case .create:  break
        }
    }

    private func draft(_ wiki: WikiModel) async {
        let answer = await wiki.redraftPlan(instructions: nil)
        if let refusal = answer.refusal {
            draftRefusal = refusal
        } else {
            model.showToast(answer.created ? WikiPlanCopy.redraftAsked(l10n) : WikiPlanCopy.redraftAlready(l10n))
        }
    }

    /// The space's public link, if it could be read: nil leaves the globe as it is when there is none.
    private func readShareLink(_ spaceID: String?) async -> ShareLinkRead? {
        guard let spaceID, let baseURL = model.baseURL else { return nil }
        return try? await APIClient(baseURL: baseURL, tokenStore: model.tokenStore).shareLink(.wiki, spaceID)
    }

    /// The home's reads, and the plan's beside them — the count on the Contents' Plan row — through a task
    /// handle, not `async let` (d22b276cc).
    private func load(_ wiki: WikiModel) async {
        let planRead = Task { await wiki.loadPlan() }
        defer { planRead.cancel() }
        await wiki.loadHome()
        await planRead.value
    }

    /// Where a Contents row goes: the home is where the reader already is; the rest open as pages.
    private func go(_ pick: WikiContentsPick) {
        switch pick {
        case .home:                         break
        case .browse:                       open(.wikiBrowse)
        case .index:                        open(.wikiIndex)
        case .plan:                         open(.wikiPlan(version: nil))
        case .article(let topic, let part): open(.wikiArticle(topic: topic, part: part))
        case .doc(let slug, let section):   open(.wikiDoc(slug: slug, section: section))
        }
    }

    private func actions(_ wiki: WikiModel) -> WikiHomeActions {
        WikiHomeActions(
            openEntry: { id in open(.wikiEntry(entryID: id)) },
            // The home reads the space picked as its task's id changes.
            pickSpace: { slug in wiki.selectedSlug = slug },
            search: { query in await wiki.search(query) },
            openSettings: { open(.wikiSettings) },
            createWiki: { wiki.creating = true },
            openContents: { contentsShown = true },
            openActivity: { open(.wikiActivity) },
            openShare: { sharing = true },
            openDoc: { slug in go(.doc(slug: slug, section: nil)) },
            openSection: { slug, key in go(.doc(slug: slug, section: key)) },
            openArticle: { topic in go(.article(topic: topic, part: 0)) },
            openBrowse: { go(.browse) },
            openIndex: { go(.index) },
            retry: { Task { await load(wiki) } },
            startAction: { to in act(to, wiki) })
    }

    /// A phone pushes the page; the three-column shells put it in the detail pane beside the directory.
    private func open(_ node: NavNode) {
        switch rowNavigation {
        case .push:      model.push(node)
        case .selection: model.nav.replaceTop(with: node)
        }
    }
}

/// What stands where the home page — or Activity — would be: a spinner, the reason it could not be read,
/// or — only after a read that succeeded — the setup card of an account with no space yet, or that the wiki is
/// off for this account.
struct WikiHomePlaceholder: View {
    @Environment(\.l10n) private var l10n
    let wiki: WikiModel
    /// The read the page waits on: the spaces list, for the home's head; Activity's own.
    let state: ListLoadState
    let retry: () async -> Void

    var body: some View {
        if wiki.disabled {
            WikiDisabledNote()
        } else if state.lastLoadFailed {
            ContentUnavailableView {
                Label(l10n.t(OrbitL10n.Wiki.wikiLoadFailed), systemImage: AppSection.wiki.systemImage)
            } description: {
                Text(l10n.t(OrbitL10n.Wiki.checkConnection))
            } actions: {
                Button(l10n.t(OrbitL10n.Common.retry)) { Task { await retry() } }
            }
        } else if wiki.spacesState.hasLoaded && wiki.spaces.isEmpty {
            WikiFirstStartScreen(wiki: wiki)
        } else {
            ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
        }
    }
}

/// The Wiki of an account with no wiki (mock 41 ⑧): the same card, whose first step makes one. A wiki describes a
/// repository, so with no workspace on one there is nothing to offer yet and the step says so — once the workspaces are
/// read, so a first look does not say it of an account that has them. While Trash holds a wiki, the page says so and
/// opens it (docs/mocks/wiki-trash): with no wiki left, that is the one way back to it.
struct WikiFirstStartScreen: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let wiki: WikiModel

    @State private var creating = false

    var body: some View {
        let workspaces = model.wikiWorkspacesLoading || model.wikiWorkspaceChoices.contains { $0.repository != nil }
        WikiFirstStartPage(card: WikiStartLogic.firstCard(workspaces: workspaces, l10n: l10n), trashed: wiki.trash.count,
                           openTrash: { model.push(.wikiTrash) }) { _ in creating = true }
            .sheet(isPresented: $creating) { WikiCreateSheet(wiki: wiki) }
    }
}

/// The Wiki section's detail on the three-column shells: whichever page is on top of its stack, and with
/// nothing opened over it the space's home — Home lit in the directory column beside it (mock 32).
struct WikiDetailPane: View {
    @Environment(AppModel.self) private var model

    var body: some View {
        #if os(macOS)
        macBody
        #else
        standardPane.wikiChatToolbar()
        #endif
    }

    @ViewBuilder
    private var standardPane: some View {
        if let id = model.selectedWikiEntryID {
            WikiEntryView(entryID: id).id(id)
        } else if model.nav.wikiReviewOnTop {
            WikiReviewView()
        } else if model.nav.wikiActivityOnTop {
            WikiActivityView()
        } else if model.nav.wikiSettingsOnTop {
            WikiSettingsView()
        } else if model.nav.wikiTrashOnTop {
            WikiTrashView()
        } else if let run = model.nav.selectedWikiRunID {
            WikiRunView(changesetID: run).id(run)
        } else if let job = model.nav.selectedWikiJobID {
            WikiJobView(jobID: job).id(job)
        } else if let article = model.nav.selectedWikiArticle {
            WikiArticleScreen(address: article).id(article)
        } else if model.nav.wikiBrowseOnTop {
            WikiBrowseScreen()
        } else if model.nav.wikiIndexOnTop {
            WikiIndexScreen()
        } else if let doc = model.nav.selectedWikiDoc {
            WikiDocScreen(address: doc).id(doc)
        } else if let plan = model.nav.selectedWikiPlan {
            WikiPlanScreen(address: plan).id(plan)
        } else if model.wiki?.disabled == true {
            WikiDisabledNote()
        } else {
            WikiHomeView(rowNavigation: .selection)
        }
    }

    #if os(macOS)
    @ViewBuilder
    private var macBody: some View {
        if let id = model.selectedWikiEntryID {
            drawerOverUnderlying { WikiEntryView(entryID: id).id(id) }
        } else if let run = model.nav.selectedWikiRunID {
            drawerOverUnderlying { WikiRunView(changesetID: run).id(run) }
        } else {
            standardPane
        }
    }
    /// Web `.wk-with-drawer`: keeps the underlying page visible behind a subtle scrim and slides a 560pt
    /// drawer over its trailing edge, dismissed by clicking the scrim, pressing Esc, or the drawer's `×`.
    private func drawerOverUnderlying<Drawer: View>(@ViewBuilder _ drawer: () -> Drawer) -> some View {
        ZStack(alignment: .trailing) {
            underlyingView
                .allowsHitTesting(false)
            Color.black.opacity(0.18)
                .ignoresSafeArea()
                .onTapGesture { model.nav.pop() }
            drawer()
                .frame(maxWidth: 560, maxHeight: .infinity)
                .background(OrbitTokens.Palette.bgBase)
                .overlay(alignment: .leading) {
                    Rectangle().fill(OrbitTokens.Palette.borderSubtle).frame(width: 1)
                }
                .shadow(color: .black.opacity(0.12), radius: 16, x: -4, y: 0)
        }
        .onExitCommand { model.nav.pop() }
    }

    /// The page beneath the top `.wikiEntry` or `.wikiRun` frame (mirroring `EntryRoute` & `RunRoute`).
    @ViewBuilder
    private var underlyingView: some View {
        let beneath = model.nav.path.dropLast().last
        switch beneath {
        case .wikiActivity?:
            WikiActivityView()
        case .wikiDoc(let slug, let section)?:
            WikiDocScreen(address: WikiDocAddress(slug: slug, section: section)).id(WikiDocAddress(slug: slug, section: section))
        case .wikiArticle(let topic, let part)?:
            WikiArticleScreen(address: WikiArticleAddress(topic: topic, part: part)).id(WikiArticleAddress(topic: topic, part: part))
        case .wikiBrowse?:
            WikiBrowseScreen()
        case .wikiIndex?:
            WikiIndexScreen()
        case .wikiPlan(let version)?:
            WikiPlanScreen(address: WikiPlanAddress(version: version)).id(WikiPlanAddress(version: version))
        case .wikiPlanDoc(let slug, let version)?:
            WikiPlanScreen(address: WikiPlanAddress(version: version, doc: slug)).id(WikiPlanAddress(version: version, doc: slug))
        case .wikiPlanSection(let slug, let index, let version)?:
            WikiPlanScreen(address: WikiPlanAddress(version: version, doc: slug, section: index)).id(WikiPlanAddress(version: version, doc: slug, section: index))
        default:
            WikiHomeView(rowNavigation: .selection)
        }
    }
    #endif
}

/// The Wiki section reached on an account the server has not switched the wiki on for — a link, or a
/// section kept from before: the web page's own sentence, not a failure to retry.
struct WikiDisabledNote: View {
    @Environment(\.l10n) private var l10n
    var body: some View {
        ContentUnavailableView(WikiCopy.title(l10n), systemImage: AppSection.wiki.systemImage,
                               description: Text(WikiCopy.disabledNote(l10n)))
    }
}

// MARK: - the articles

/// The Contents sheet over the model's directory, read when it opens.
struct WikiContentsScreen: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let at: WikiContentsAt
    let pick: (WikiContentsPick) -> Void

    var body: some View {
        if let wiki = model.wiki {
            // A space with a confirmed plan reads by its documents; before one, by its topic articles.
            let docGroups = WikiDocLogic.readsByDocs(wiki.docsDirectory) ? wiki.docsDirectory.map(WikiDocLogic.directoryGroups) ?? [] : []
            WikiContentsSheet(groups: docGroups.isEmpty ? wiki.directory.map({ WikiArticleLogic.directoryGroups($0, l10n: l10n) }) ?? [] : [], at: at,
                              docGroups: docGroups,
                              planPending: wiki.plan.map { WikiPlanLogic.pending($0, runnerOnline: model.wikiMaintenanceRunnerOnline) } ?? 0,
                              pick: pick)
                .task {
                    await wiki.loadDocsDirectory()
                    await wiki.loadDirectory()
                    await wiki.loadPlan()
                }
        } else {
            ProgressView()
        }
    }
}

/// The article and document pages push what they open onto the section's stack; Contents' Home goes back
/// to the root.
@MainActor func wikiGo(_ model: AppModel, _ pick: WikiContentsPick) {
    switch pick {
    case .home:                         model.nav.popToRoot()
    case .browse:                       model.push(.wikiBrowse)
    case .index:                        model.push(.wikiIndex)
    case .plan:                         model.push(.wikiPlan(version: nil))
    case .article(let topic, let part): model.push(.wikiArticle(topic: topic, part: part))
    case .doc(let slug, let section):   model.push(.wikiDoc(slug: slug, section: section))
    }
}

/// One of a topic's articles, or — while the topic has none — its entries alone.
struct WikiArticleScreen: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    let address: WikiArticleAddress

    @State private var contentsShown = false

    var body: some View {
        if let wiki = model.wiki {
            Group {
                if let article = wiki.articles[address] {
                    // The entries it was written from, as its read carries them; an older server's
                    // read carries none, and the topic's own entries stand in.
                    WikiArticlePage(article: article, entries: article.entries ?? wiki.topicEntries[address.topic],
                                    detail: { id in wiki.detail(id) }, actions: actions(wiki))
                } else if wiki.missingArticles.contains(address) {
                    WikiTopicEntriesPage(title: topicTitle(wiki), entries: wiki.topicEntries[address.topic] ?? [],
                                         actions: actions(wiki))
                } else if wiki.failedArticles.contains(address) {
                    ContentUnavailableView {
                        Label(l10n.t(OrbitL10n.Wiki.articleLoadFailed), systemImage: AppSection.wiki.systemImage)
                    } description: {
                        Text(l10n.t(OrbitL10n.Wiki.checkConnection))
                    } actions: {
                        Button(l10n.t(OrbitL10n.Common.retry)) { Task { await wiki.loadArticle(address) } }
                    }
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .task {
                await wiki.loadArticle(address)
                if wiki.missingArticles.contains(address) && wiki.directory == nil { await wiki.loadDirectory() }
            }
            .refreshable { await wiki.loadArticle(address) }
            .sheet(isPresented: $contentsShown) {
                WikiContentsScreen(at: .article(topic: address.topic, part: address.part)) { pick in wikiGo(model, pick) }
            }
        } else {
            ProgressView()
        }
    }

    /// The topic's name, as the directory has it; its slug before the directory is read.
    private func topicTitle(_ wiki: WikiModel) -> String {
        let groups = wiki.directory.map({ WikiArticleLogic.directoryGroups($0, l10n: l10n) }) ?? []
        for group in groups {
            if let topic = group.topics.first(where: { $0.slug == address.topic }) { return topic.title }
        }
        return address.topic
    }

    private func actions(_ wiki: WikiModel) -> WikiArticleActions {
        WikiArticleActions(
            openEntry: { id in model.push(.wikiEntry(entryID: id)) },
            openArticle: { topic, part in model.push(.wikiArticle(topic: topic, part: part)) },
            openBrowse: { model.push(.wikiBrowse) },
            openContents: { contentsShown = true },
            readEntry: { id in Task { await wiki.loadEntry(id) } })
    }
}

/// A topic with no article yet: its entries by kind, and why there is no text over them.
struct WikiTopicEntriesPage: View {
    @Environment(\.l10n) private var l10n
    let title: String
    let entries: [WikiEntry]
    var actions = WikiArticleActions()

    /// One kind's entries under its title. The group is the row the page's ForEach draws, so that
    /// closure holds no branch or second ForEach of its own.
    private func entryGroupSection(_ group: WikiArticleLogic.EntryGroup) -> some View {
        Section(group.title) {
            ForEach(group.entries) { entry in
                Button { actions.openEntry(entry.id) } label: {
                    HStack(alignment: .firstTextBaseline, spacing: 8) {
                        Text(entry.displayTitle)
                            .font(.orbitProse)
                            .foregroundStyle(Color.primary)
                            .lineLimit(1)
                        Spacer(minLength: 8)
                        if let trust = entry.trust, trust != .unknown {
                            WikiBadge(text: WikiCopy.trustLabel(trust, l10n: l10n), tone: WikiLogic.trustTone(trust))
                        }
                    }
                    .contentShape(Rectangle())
                }
                .buttonStyle(.plain)
            }
        }
    }

    var body: some View {
        #if os(macOS)
        MacWikiTopicEntriesPage(title: title, entries: entries, actions: actions)
        #else
        phoneBody
        #endif
    }

    private var phoneBody: some View {
        List {
            Section {
                Text(title)
                    .font(.title.bold())
                    .listRowSeparator(.hidden)
                Text(WikiArticleCopy.noArticleYet(l10n))
                    .font(.orbitLabel)
                    .foregroundStyle(.secondary)
                    .listRowSeparator(.hidden)
            }
            ForEach(WikiArticleLogic.entryGroups(entries, cited: [], l10n: l10n)) { group in
                entryGroupSection(group)
            }
        }
        .listStyle(.plain)
        .softTopEdgeEffect()
        .toolbar {
            ToolbarItem(placement: .primaryAction) {
                Button(action: actions.openContents) { Image(systemName: "list.bullet") }
                    .accessibilityLabel(WikiArticleCopy.contents(l10n))
            }
        }
    }
}

/// Browse by category over the model's directory.
struct WikiBrowseScreen: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    @State private var contentsShown = false

    var body: some View {
        if let wiki = model.wiki {
            Group {
                if let directory = wiki.docsDirectory, WikiDocLogic.readsByDocs(directory) {
                    WikiDocsBrowsePage(directory: directory,
                                       actions: WikiDocActions(openDoc: { slug in model.push(.wikiDoc(slug: slug, section: nil)) },
                                                               openContents: { contentsShown = true }),
                                       openSection: { slug, key in model.push(.wikiDoc(slug: slug, section: key)) })
                } else {
                    WikiBrowsePage(categories: wiki.directory.map({ WikiArticleLogic.browseCategories($0, l10n: l10n) }) ?? [],
                                   actions: WikiArticleActions(
                                       openArticle: { topic, part in model.push(.wikiArticle(topic: topic, part: part)) },
                                       openContents: { contentsShown = true }))
                }
            }
            .task {
                await wiki.loadDocsDirectory()
                await wiki.loadDirectory()
            }
            .refreshable {
                await wiki.loadDocsDirectory()
                await wiki.loadDirectory()
            }
            .sheet(isPresented: $contentsShown) {
                WikiContentsScreen(at: .browse) { pick in wikiGo(model, pick) }
            }
        } else {
            ProgressView()
        }
    }
}

/// The A–Z index over the model's index read.
struct WikiIndexScreen: View {
    @Environment(AppModel.self) private var model
    @State private var contentsShown = false

    var body: some View {
        if let wiki = model.wiki {
            Group {
                if let index = wiki.docIndex, index.plan != nil {
                    WikiDocsIndexPage(items: index.items,
                                      actions: WikiDocActions(openDoc: { slug in model.push(.wikiDoc(slug: slug, section: nil)) },
                                                              openContents: { contentsShown = true }),
                                      openSection: { slug, key in model.push(.wikiDoc(slug: slug, section: key)) })
                } else {
                    let items = wiki.articleIndex?.items ?? []
                    WikiIndexPage(groups: WikiArticleLogic.indexGroups(items), count: items.count,
                                  actions: WikiArticleActions(
                                      openArticle: { topic, part in model.push(.wikiArticle(topic: topic, part: part)) },
                                      openContents: { contentsShown = true }))
                }
            }
            .task {
                await wiki.loadDocIndex()
                await wiki.loadArticleIndex()
            }
            .refreshable {
                await wiki.loadDocIndex()
                await wiki.loadArticleIndex()
            }
            .sheet(isPresented: $contentsShown) {
                WikiContentsScreen(at: .index) { pick in wikiGo(model, pick) }
            }
        } else {
            ProgressView()
        }
    }
}

// MARK: - one entry

/// One entry's page, and the three forms its actions open.
struct WikiEntryView: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    /// A wide shell: a source's task opens over the entry (owner decision 2026-11-12).
    @Environment(\.opensTasksOverPage) private var opensTasksOverPage
    let entryID: String
    /// How a source row navigates. The phone's stacks push the task over the entry page, so the back
    /// swipe returns to it; the wide shells open it over the page instead (owner decision
    /// 2026-11-12).
    var rowNavigation: SessionRowNavigation = .selection

    private enum Form: Identifiable {
        case edit, supersede
        var id: Self { self }
    }

    @State private var form: Form?
    @State private var retiring = false
    @State private var reason = ""
    @State private var notice: String?
    @State private var noticeTitle = ""

    var body: some View {
        if let wiki = model.wiki {
            TimelineView(.periodic(from: .now, by: 60)) { context in
                if wiki.disabled {
                    WikiDisabledNote()
                } else if let detail = wiki.detail(entryID) {
                    WikiEntryPage(detail: detail, now: context.date,
                                  sessionTitle: { id in
                                      Self.card(.session, id).flatMap(title(of:))
                                          ?? model.session(id: PublicID.toPublic(id))?.title
                                  },
                                  sourceTitle: { source in Self.card(for: source).flatMap(title(of:)) },
                                  busy: wiki.busy, actions: actions(wiki, detail))
                } else if wiki.isMissing(entryID) {
                    ContentUnavailableView(WikiCopy.noEntrySelected(l10n), systemImage: AppSection.wiki.systemImage)
                } else if wiki.loadFailed(entryID) {
                    ContentUnavailableView {
                        Label(l10n.t(OrbitL10n.Wiki.entryLoadFailed), systemImage: AppSection.wiki.systemImage)
                    } description: {
                        Text(l10n.t(OrbitL10n.Wiki.checkConnection))
                    } actions: {
                        Button(l10n.t(OrbitL10n.Common.retry)) { Task { await wiki.loadEntry(entryID) } }
                    }
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .task { await wiki.loadEntry(entryID) }
            .refreshable { await wiki.loadEntry(entryID) }
            // The cards this page names are asked for whenever what it names changes — on the first
            // read and after every re-read — in one batch.
            .task(id: wiki.detail(entryID)) { noteCards(wiki) }
            .onAppear { wiki.entryAppeared(entryID) }
            .onDisappear { wiki.entryDisappeared(entryID) }
            .sheet(item: $form) { form in
                if let detail = wiki.detail(entryID) {
                    WikiEntryForm(mode: form == .edit ? .edit : .supersede, entry: detail.entry) { title, summary in
                        let answer = form == .edit
                            ? await wiki.edit(detail.entry, title: title, summary: summary)
                            : await wiki.supersede(detail.entry, title: title, summary: summary)
                        finish(answer, done: form == .edit ? WikiCopy.saved(l10n) : WikiCopy.superseded(l10n),
                               failure: form == .edit ? WikiCopy.entrySaveFailed(l10n) : WikiCopy.entrySupersedeFailed(l10n))
                        return answer == nil
                    }
                }
            }
            .alert(WikiCopy.retire(l10n), isPresented: $retiring) {
                TextField(WikiCopy.reasonPlaceholder(l10n), text: $reason)
                Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) { reason = "" }
                Button(WikiCopy.retireConfirm(l10n), role: .destructive) {
                    let why = reason.trimmingCharacters(in: .whitespacesAndNewlines)
                    reason = ""
                    guard let entry = wiki.detail(entryID)?.entry, !why.isEmpty else { return }
                    Task { finish(await wiki.retire(entry, reason: why), done: WikiCopy.retired(l10n), failure: WikiCopy.entryRetireFailed(l10n)) }
                }
                // A retirement says why, as the web's does: no reason, no Retire.
                .disabled(reason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            } message: {
                Text(WikiCopy.retireNote(l10n))
            }
            .alert(noticeTitle, isPresented: Binding(get: { notice != nil },
                                                          set: { if !$0 { notice = nil } })) {
                Button(l10n.t(OrbitL10n.Common.ok), role: .cancel) { notice = nil }
            } message: {
                Text(notice ?? "")
            }
        } else {
            ProgressView()
        }
    }

    private func actions(_ wiki: WikiModel, _ detail: WikiEntryDetail) -> WikiEntryActions {
        WikiEntryActions(
            edit: { form = .edit },
            supersede: { form = .supersede },
            retire: { retiring = true },
            copyLink: { copyLink(wiki, detail.entry) },
            openSession: { id in model.openFromConversation(.session(PublicID.toPublic(id)), overConsole: false) },
            // A source's task opens over the entry page it was read on: pushed on the phone's stack,
            // so back returns here; over the entry as the wide shells' panel elsewhere (owner
            // decision 2026-11-12).
            openTask: { id in
                if rowNavigation == .push { model.push(.taskDetail(taskID: PublicID.toPublic(id))) }
                else { model.open(.task(id: PublicID.toPublic(id)), overPage: opensTasksOverPage) }
            },
            confirm: {
                Task { finish(await wiki.confirm(detail.entry), done: WikiModeCopy.confirmed(l10n), failure: WikiCopy.entryConfirmFailed(l10n)) }
            },
            reject: { reason in
                Task { finish(await wiki.reject(detail.entry.id, reason: reason), done: WikiModeCopy.rejected(l10n), failure: WikiCopy.entryRejectFailed(l10n)) }
            })
    }

    // MARK: the titles a card read gives

    /// The task or session a source cites, as an Orbit link — the two kinds the web draws as the
    /// conversation's own link cards. A turn names its session.
    private static func card(for source: WikiSource) -> OrbitLinkRef? {
        guard let ref = source.ref else { return nil }
        switch source.kind {
        case .task?: return card(.task, ref)
        case .turn?: return source.locator?["turnId"] == nil ? nil : card(.session, ref)
        default:     return nil
        }
    }

    private static func card(_ kind: OrbitLinkKind, _ id: String) -> OrbitLinkRef? {
        guard let uuid = PublicID.toUUID(id) else { return nil }
        return OrbitLinkRef(target: OrbitLinkTarget(kind: kind, id: uuid),
                            source: .reference("orbit-\(kind.rawValue):\(PublicID.toPublic(uuid))"))
    }

    /// The title its card read gave, once one has.
    private func title(of ref: OrbitLinkRef) -> String? {
        guard let content = model.linkCards?.content(for: ref), content.state == .ready else { return nil }
        return content.title
    }

    /// Ask the app's one card store for the objects this page names — one batched read, the one the
    /// web's page makes (`link-previews`), and nothing re-read that is still current.
    private func noteCards(_ wiki: WikiModel) {
        guard let detail = wiki.detail(entryID) else { return }
        let sources = detail.sources.compactMap(Self.card(for:))
        let sessions = detail.exposure.compactMap(\.sessionId).compactMap { Self.card(.session, $0) }
        model.linkCards?.note(sources + sessions)
    }

    /// The entry's page on the web — `/wiki/<space>/e/<id>` — the drawer's own Copy link.
    private func copyLink(_ wiki: WikiModel, _ entry: WikiEntry) {
        let slug = wiki.spaces.first { PublicID.storageKey($0.id) == PublicID.storageKey(entry.spaceId ?? "") }?.slug
            ?? wiki.currentSpace?.slug
        guard let baseURL = model.baseURL,
              let url = OrbitLinkParser.pageURL(for: OrbitLinkTarget(kind: .wiki, id: entry.id),
                                                baseURL: baseURL, wikiSpaceSlug: slug) else { return }
        PlatformPasteboard.copyString(url.absoluteString)
        model.showToast(WikiCopy.linkCopied(l10n))
    }

    private func finish(_ answer: String?, done: String, failure: String) {
        if let answer {
            noticeTitle = failure
            notice = answer
        } else {
            model.showToast(done)
        }
    }
}

/// Edit or Supersede: the title and the one-line summary, and what the write does.
private struct WikiEntryForm: View {
    @Environment(\.l10n) private var l10n
    enum Mode { case edit, supersede }

    let mode: Mode
    let entry: WikiEntry
    /// The write; true when it landed and the form can close.
    let submit: (String, String) async -> Bool

    @Environment(\.dismiss) private var dismiss
    @State private var title: String
    @State private var summary: String
    @State private var saving = false

    init(mode: Mode, entry: WikiEntry, submit: @escaping (String, String) async -> Bool) {
        self.mode = mode
        self.entry = entry
        self.submit = submit
        _title = State(initialValue: entry.title ?? "")
        _summary = State(initialValue: entry.summary ?? "")
    }

    private var blank: Bool {
        title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
            || summary.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(WikiCopy.titlePlaceholder(l10n), text: $title)
                    TextField(WikiCopy.summaryPlaceholder(l10n), text: $summary, axis: .vertical)
                        .lineLimit(2...5)
                } footer: {
                    Text(mode == .edit ? WikiCopy.editNote(l10n) : WikiCopy.supersedeNote(l10n))
                }
            }
            .navigationTitle(mode == .edit ? WikiCopy.edit(l10n) : WikiCopy.supersede(l10n))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(l10n.t(OrbitL10n.Common.cancel)) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(mode == .edit ? WikiCopy.save(l10n) : WikiCopy.supersedeConfirm(l10n)) {
                        saving = true
                        let newTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
                        let newSummary = summary.trimmingCharacters(in: .whitespacesAndNewlines)
                        Task {
                            let landed = await submit(newTitle, newSummary)
                            saving = false
                            if landed { dismiss() }
                        }
                    }
                    .disabled(blank || saving)
                }
            }
        }
    }
}

// MARK: - Review

/// Review: the current space's proposals waiting for the owner, one card at a time. Each space is reviewed in
/// its own Review (owner, 2026-12-17).
struct WikiReviewView: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model

    @State private var editing: WikiLogic.ReviewCard?
    /// A challenge whose Amend form is open.
    @State private var amending: WikiLogic.ReviewCard?
    /// A challenge whose Retire… dialog is open, and the reason the dialog holds: the challenge's own until the
    /// owner changes it.
    @State private var retiring: WikiLogic.ReviewCard?
    @State private var retireReason = ""
    @State private var notice: String?

    var body: some View {
        if let wiki = model.wiki {
            TimelineView(.periodic(from: .now, by: 60)) { context in
                if wiki.reviewState.hasLoaded || !wiki.review.isEmpty {
                    WikiReviewPage(cards: wiki.reviewCards,
                                   mode: WikiModeLogic.mode(of: wiki.currentSpace?.settings),
                                   entry: { id in wiki.detail(id)?.entry },
                                   now: context.date, busy: wiki.busy, actions: actions(wiki))
                } else if wiki.reviewState.lastLoadFailed {
                    ContentUnavailableView {
                        Label(l10n.t(OrbitL10n.Wiki.reviewLoadFailed), systemImage: AppSection.wiki.systemImage)
                    } actions: {
                        Button(l10n.t(OrbitL10n.Common.retry)) { Task { await wiki.loadReview() } }
                    }
                } else {
                    ProgressView().frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .task(id: wiki.currentSpace?.id) { await wiki.loadReview() }
            // The entries the waiting ops name — an amend's "before", a retire's title — read as the
            // queue changes, not only when the page first appears.
            .task(id: wiki.review.map(\.id)) { await wiki.loadEntriesNamed(by: wiki.reviewCards) }
            .refreshable { await wiki.loadReview() }
            // A form's refusal stays in the form, beside the words it is about; the page's alert is
            // under the sheet.
            .sheet(item: $editing) { card in
                WikiProposalForm(card: card, entry: card.op.entryId.flatMap { wiki.detail($0)?.entry }) { edited in
                    let answer = await wiki.decide(card, .edit, edited: edited)
                    if answer == nil { landed(card, action: .edit, renamed: edited.title) }
                    return answer
                }
            }
            .sheet(item: $amending) { card in
                if let entry = card.op.entryId.flatMap({ wiki.detail($0)?.entry }) {
                    WikiChallengeAmendForm(entry: entry) { edited in
                        let answer = await wiki.decide(card, .amend, edited: edited)
                        if answer == nil { landed(card, action: .amend, renamed: edited.title) }
                        return answer
                    }
                }
            }
            // A challenge's Retire…: the entry page's own dialog, with what retiring does and that it cannot be undone,
            // and the reason filled in from the challenge. Cancel goes first. The reason goes with the decide as its
            // note, which the server records as the retirement's reason.
            .alert(WikiCopy.retire(l10n), isPresented: Binding(get: { retiring != nil },
                                                         set: { if !$0 { retiring = nil } }),
                   presenting: retiring) { card in
                TextField(WikiCopy.reasonPlaceholder(l10n), text: $retireReason)
                Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) { retireReason = "" }
                Button(WikiCopy.retireConfirm(l10n), role: .destructive) {
                    let why = retireReason.trimmingCharacters(in: .whitespacesAndNewlines)
                    retireReason = ""
                    guard !why.isEmpty else { return }
                    Task {
                        let answer = await wiki.decide(card, .retire, note: why)
                        finish(answer, card: card, action: .retire)
                    }
                }
                // A retirement says why, as the entry page's does: no reason, no Retire.
                .disabled(retireReason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
            } message: { _ in
                Text(WikiCopy.retireNote(l10n))
            }
            .alert(WikiCopy.decideFailed(l10n), isPresented: Binding(get: { notice != nil },
                                                          set: { if !$0 { notice = nil } })) {
                Button(l10n.t(OrbitL10n.Common.ok), role: .cancel) { notice = nil }
            } message: {
                Text(notice ?? "")
            }
        } else {
            ProgressView()
        }
    }

    private func actions(_ wiki: WikiModel) -> WikiReviewActions {
        WikiReviewActions(
            decide: { card, action, reason in
                Task {
                    let answer = await wiki.decide(card, action, reason: reason)
                    finish(answer, card: card, action: action)
                }
            },
            edit: { card in editing = card },
            openSession: { id in model.openFromConversation(.session(PublicID.toPublic(id)), overConsole: false) },
            amend: { card in amending = card },
            retire: { card in
                retireReason = card.op.payload?["reason"]?.stringValue ?? ""
                retiring = card
            })
    }

    /// A refusal opens the alert with the server's reason; an answer that landed is floated.
    private func finish(_ answer: String?, card: WikiLogic.ReviewCard, action: WikiDecideAction) {
        if let answer {
            notice = answer
        } else {
            landed(card, action: action)
        }
    }

    /// An answer that landed floats its outcome in the answer's own words, with the entry it was about
    /// under it — by then the pager has moved on to the next card, so a bare "Decided" named neither.
    /// An edit names the entry by the title the owner gave it.
    private func landed(_ card: WikiLogic.ReviewCard, action: WikiDecideAction, renamed: String? = nil) {
        let entry = card.op.entryId.flatMap { model.wiki?.detail($0)?.entry }
        model.showToast(WikiLogic.decidedToast(op: card.op.op, action: action, l10n: l10n),
                        subtitle: renamed ?? WikiLogic.knownTitle(card, entry: entry))
    }
}

/// A challenge's Amend: the owner's version of the entry it names — its title and one line — written
/// as the owner's revision; the anchors are checked again (contract `anchorRules.verify.answers.amend`).
/// Only what changed is sent, and with nothing changed the answer waits: an Amend that changes nothing
/// is a Keep.
private struct WikiChallengeAmendForm: View {
    @Environment(\.l10n) private var l10n
    let entry: WikiEntry
    /// The answer: nil once it landed and the form can close, else the refusal, which stays here.
    let submit: (WikiEntryChanges) async -> String?

    @Environment(\.dismiss) private var dismiss
    @State private var title: String
    @State private var summary: String
    @State private var saving = false
    @State private var refusal: String?

    init(entry: WikiEntry, submit: @escaping (WikiEntryChanges) async -> String?) {
        self.entry = entry
        self.submit = submit
        _title = State(initialValue: entry.title ?? "")
        _summary = State(initialValue: entry.summary ?? "")
    }

    private var changes: WikiEntryChanges {
        let newTitle = title.trimmingCharacters(in: .whitespacesAndNewlines)
        let newSummary = summary.trimmingCharacters(in: .whitespacesAndNewlines)
        return WikiEntryChanges(
            title: newTitle != (entry.title ?? "").trimmingCharacters(in: .whitespacesAndNewlines) ? newTitle : nil,
            summary: newSummary != (entry.summary ?? "").trimmingCharacters(in: .whitespacesAndNewlines) ? newSummary : nil)
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(WikiCopy.titlePlaceholder(l10n), text: $title)
                    TextField(WikiCopy.summaryPlaceholder(l10n), text: $summary, axis: .vertical)
                        .lineLimit(2...5)
                } footer: {
                    Text(WikiModeCopy.amendNote(l10n))
                }
                if let refusal {
                    Section { Text(refusal).foregroundStyle(.red) }
                }
            }
            .navigationTitle(WikiModeCopy.amend(l10n))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(WikiModeCopy.cancel(l10n)) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(WikiModeCopy.amend(l10n)) {
                        saving = true
                        let edited = changes
                        Task {
                            refusal = await submit(edited)
                            saving = false
                            if refusal == nil { dismiss() }
                        }
                    }
                    .disabled(saving || (changes.title == nil && changes.summary == nil)
                              || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }
}

/// Edit on a Review card: the owner's version of the proposal's title and one line, accepted as
/// theirs. For an amendment the other changes it proposed ride along untouched.
private struct WikiProposalForm: View {
    @Environment(\.l10n) private var l10n
    let card: WikiLogic.ReviewCard
    let entry: WikiEntry?
    /// The answer: nil once it landed and the form can close, else the refusal, which stays here.
    let submit: (WikiEntryChanges) async -> String?

    @Environment(\.dismiss) private var dismiss
    @State private var title: String
    @State private var summary: String
    @State private var saving = false
    @State private var refusal: String?

    init(card: WikiLogic.ReviewCard, entry: WikiEntry?, submit: @escaping (WikiEntryChanges) async -> String?) {
        self.card = card
        self.entry = entry
        self.submit = submit
        let payload = card.op.payload
        let draft = payload?["entry"] ?? payload?["changes"]
        _title = State(initialValue: draft?["title"]?.stringValue ?? entry?.title ?? "")
        _summary = State(initialValue: draft?["summary"]?.stringValue ?? entry?.summary ?? "")
    }

    /// The owner's version: an add or a supersede merges it over the draft on the server; an amend's
    /// version replaces the proposed changes, so the ones this form does not show are carried over.
    private var edited: WikiEntryChanges {
        var changes = WikiEntryChanges(title: title.trimmingCharacters(in: .whitespacesAndNewlines),
                                       summary: summary.trimmingCharacters(in: .whitespacesAndNewlines))
        if card.op.op == .amend, let proposed = card.op.payload?["changes"] {
            changes.fields = proposed["fields"]
            if case .array(let topics)? = proposed["topics"] { changes.topics = topics.compactMap(\.stringValue) }
            if case .array(let aliases)? = proposed["aliases"] { changes.aliases = aliases.compactMap(\.stringValue) }
            // As written, not as echoed: the server's copy carries keys an anchor is refused with.
            if case .array(let anchors)? = proposed["anchors"] { changes.anchors = anchors.map(WikiLogic.anchorInput) }
        }
        return changes
    }

    var body: some View {
        NavigationStack {
            Form {
                Section {
                    TextField(WikiCopy.titlePlaceholder(l10n), text: $title)
                    TextField(WikiCopy.summaryPlaceholder(l10n), text: $summary, axis: .vertical)
                        .lineLimit(2...5)
                } footer: {
                    Text(WikiCopy.acceptNote(l10n))
                }
                if let refusal {
                    Section { Text(refusal).foregroundStyle(.red) }
                }
            }
            .navigationTitle(WikiCopy.reviewEdit(l10n))
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .toolbar {
                ToolbarItem(placement: .cancellationAction) {
                    Button(l10n.t(OrbitL10n.Common.cancel)) { dismiss() }
                }
                ToolbarItem(placement: .confirmationAction) {
                    Button(WikiCopy.accept(l10n)) {
                        saving = true
                        let version = edited
                        Task {
                            refusal = await submit(version)
                            saving = false
                            if refusal == nil { dismiss() }
                        }
                    }
                    .disabled(saving || title.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)
                }
            }
        }
    }
}
