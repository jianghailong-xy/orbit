import SwiftUI
import OrbitKit

// The Wiki's middle column on the three-column shells — the iPad's and the Mac's (design §12.3, mock 32): the
// directory as a column, the very rows a phone's Contents sheet lists (`WikiContentsRows`) — Home, Browse by
// category, the A–Z index and the Plan, then the confirmed plan's categories and documents, or before a plan
// every category's topic articles — under the space's name. A row puts its page in the detail pane beside
// it, the home at the stack's root, and the row of the page on show is lit (`NavState.wikiContentsAt`): none
// while Activity, Review or the settings are, which open in the detail pane from the home's bar.

/// The directory column, over the model's reads.
struct WikiContentsColumn: View {
    @Environment(\.l10n) private var l10n
    @Environment(AppModel.self) private var model
    #if os(macOS)
    /// The foot's Share opens the space's link panel, as the web column's Share button does.
    @State private var sharing = false
    /// The space's public link, so the foot shows the green `Shared · Live` pill when one is open.
    @State private var shareRead: ShareLinkRead?
    /// The search panel, from the line under the name.
    @State private var searching = false
    #endif

    var body: some View {
        if let wiki = model.wiki {
            // A space with a confirmed plan reads by its documents; before one, by its topic articles.
            let docGroups = WikiDocLogic.readsByDocs(wiki.docsDirectory) ? wiki.docsDirectory.map(WikiDocLogic.directoryGroups) ?? [] : []
            #if os(macOS)
            VStack(spacing: 0) {
                if wiki.currentSpace != nil {
                    // The pre-bar 44pt band centred on the 21pt space switcher; the 7 under it keeps the rows' spacing.
                    columnHead(wiki)
                        .frame(height: MacChromeLayout.panelHeaderHeight)
                        .padding(.vertical, -(MacChromeLayout.panelHeaderHeight - 21) / 2)
                        .padding(.leading, 16)
                        .padding(.trailing, 16)
                        .padding(.top, 25 + 5)
                        .padding(.bottom, 7)
                    MacWikiSearchButton { searching = true }
                        .padding(.horizontal, 16)
                        .padding(.bottom, 10)
                }
                ScrollView {
                    // The web's `.wk-toc-item` rows are 32pt and touch: no gap between them.
                    LazyVStack(alignment: .leading, spacing: 0) {
                        WikiContentsRows(groups: docGroups.isEmpty ? wiki.directory.map({ WikiArticleLogic.directoryGroups($0, l10n: l10n) }) ?? [] : [],
                                         at: model.nav.wikiContentsAt, docGroups: docGroups,
                                         planPending: wiki.plan.map { WikiPlanLogic.pending($0, runnerOnline: model.wikiMaintenanceRunnerOnline) } ?? 0,
                                         macColumn: true, activityLit: model.nav.wikiActivityOnTop,
                                         activityAlarm: activityAlarm(wiki), activityAlarmHelp: activityAlarmHelp(wiki),
                                         activityWaiting: wiki.currentSpaceWaiting, activeDocSection: wiki.activeDocSection,
                                         openActivity: { open(.wikiActivity) },
                                         pick: select)
                    }
                    .padding(.horizontal, 8)
                    .padding(.bottom, 12)
                }
                macFoot
            }
            .background(OrbitTokens.Palette.bgBase, ignoresSafeAreaEdges: [])
            .sheet(isPresented: $sharing) {
                if let baseURL = model.baseURL, let space = wiki.currentSpace {
                    ShareSheet(kind: .wiki, rootID: space.id, baseURL: baseURL, tokenStore: model.tokenStore) {
                        shareRead = $0
                    }
                }
            }
            .sheet(isPresented: $searching) {
                MacWikiSearchView(wikiName: wiki.currentSpace.map { WikiSpaceLogic.names(wiki.spaces)[$0.id] ?? $0.title ?? $0.slug } ?? "",
                                  search: { await wiki.search($0) },
                                  openEntry: { open(.wikiEntry(entryID: $0)) },
                                  openSection: { open(.wikiDoc(slug: $0, section: $1)) })
            }
            .task(id: wiki.currentSpace?.id) {
                shareRead = await readShareLink(wiki.currentSpace?.id)
            }
            .task(id: wiki.currentSpace?.slug) {
                await wiki.loadDocsDirectory()
                await wiki.loadDirectory()
                await wiki.loadPlan()
                await wiki.loadSpaceHealth()
            }
            #else
            List {
                ForEach(WikiContentsListLogic.columnRows(hasSpace: wiki.currentSpace != nil)) { row in
                    switch row {
                    case .head:
                        columnHead(wiki)
                    case .contents:
                        WikiContentsRows(groups: docGroups.isEmpty ? wiki.directory.map({ WikiArticleLogic.directoryGroups($0, l10n: l10n) }) ?? [] : [],
                                         at: model.nav.wikiContentsAt, docGroups: docGroups,
                                         planPending: wiki.plan.map { WikiPlanLogic.pending($0, runnerOnline: model.wikiMaintenanceRunnerOnline) } ?? 0,
                                         macColumn: isMac, activityWaiting: wiki.currentSpaceWaiting, openActivity: { open(.wikiActivity) },
                                         pick: select)
                    }
                }
            }
            .listStyle(.plain)
            .softTopEdgeEffect()
            .navigationTitle("")
            .navigationBarTitleDisplayMode(.inline)
            .task(id: wiki.currentSpace?.slug) {
                await wiki.loadDocsDirectory()
                await wiki.loadDirectory()
                await wiki.loadPlan()
            }
            #endif
        } else {
            ProgressView()
        }
    }

    /// The space's name as the first row, while a space is in view.
    @ViewBuilder
    private func columnHead(_ wiki: WikiModel) -> some View {
        if let space = wiki.currentSpace {
            head(space, wiki)
        }
    }

    /// The space's name as the column's title, as the phone's home heads its page: plain with one space, a picker
    /// among several (design §12.3.4, board docs/mocks/wiki-rail-name B). Another space starts at its home.
    private func head(_ space: WikiSpace, _ wiki: WikiModel) -> some View {
        HStack(spacing: 10) {
            #if os(macOS)
            // The web column's page title, aligned with the rows beneath it (margin-left: -6px on web).
            WikiSpacePicker(space: space, spaces: wiki.spaces, title: .orbitPageTitle,
                            pick: { slug in
                                model.nav.popToRoot()
                                wiki.selectedSlug = slug
                            },
                            manage: { open(.wikiSettings) },
                            create: { wiki.creating = true })
                .padding(.leading, -6)
            #else
            WikiSpacePicker(space: space, spaces: wiki.spaces, title: .title3.weight(.semibold),
                            pick: { slug in
                                model.nav.popToRoot()
                                wiki.selectedSlug = slug
                            },
                            manage: { open(.wikiSettings) },
                            create: { wiki.creating = true })
            #endif
            Spacer(minLength: 0)
        }
        #if os(iOS)
        .padding(.vertical, 4)
        .listRowSeparator(.hidden)
        #endif
    }

    private var isMac: Bool {
        #if os(macOS)
        true
        #else
        false
        #endif
    }

    #if os(macOS)
    /// Maintenance health alarm dot on Activity (`WikiActivityRow` in `WikiPage.tsx`): red on error, amber on warn,
    /// nil when healthy — never tied to the waiting count.
    private func activityAlarmParts(_ wiki: WikiModel) -> [WikiStatusPart] {
        guard let health = wiki.spaceHealth ?? wiki.activity?.health else { return [] }
        return WikiHealthLogic.parts(health, now: Date(), narrow: false, l10n: l10n)
            .filter { $0.mark == .dot && ($0.tone == .error || $0.tone == .warn) }
    }

    private func activityAlarm(_ wiki: WikiModel) -> WikiStatusPart.Tone? {
        let dots = activityAlarmParts(wiki)
        if dots.contains(where: { $0.tone == .error }) { return .error }
        return dots.isEmpty ? nil : .warn
    }

    private func activityAlarmHelp(_ wiki: WikiModel) -> String {
        activityAlarmParts(wiki).map(\.text).joined(separator: " · ")
    }

    private func readShareLink(_ spaceID: String?) async -> ShareLinkRead? {
        guard let spaceID, let baseURL = model.baseURL else { return nil }
        return try? await APIClient(baseURL: baseURL, tokenStore: model.tokenStore).shareLink(.wiki, spaceID)
    }

    private var shareLive: Bool {
        shareRead?.link.map { $0.state != .ended } ?? false
    }

    /// `.wk-rail-foot`: Settings and Share (or green `Shared · Live`) under a hairline.
    private var macFoot: some View {
        VStack(spacing: 0) {
            Divider().overlay(OrbitTokens.Palette.borderSubtle)
            HStack(spacing: 6) {
                MacWikiFootButton(title: WikiModeCopy.settings(l10n), glyph: "gearshape") { open(.wikiSettings) }
                if shareLive {
                    MacWikiLiveShareButton(title: l10n.t(OrbitL10n.Wiki.shareLiveLabel)) { sharing = true }
                } else {
                    MacWikiFootButton(title: l10n.t(OrbitL10n.Wiki.shareLabel), glyph: "globe") { sharing = true }
                }
                Spacer(minLength: 0)
            }
            .padding(.horizontal, 10)
            .padding(.vertical, 10)
        }
        .background(OrbitTokens.Palette.bgBase)
    }
    #endif

    /// A row's page into the detail pane, in place of whatever was there, the pages opened over it included: the
    /// home is the stack's root, every other page the one frame above it.
    private func select(_ pick: WikiContentsPick) {
        switch pick {
        case .home:                         model.nav.popToRoot()
        case .browse:                       open(.wikiBrowse)
        case .index:                        open(.wikiIndex)
        case .plan:                         open(.wikiPlan(version: nil))
        case .article(let topic, let part): open(.wikiArticle(topic: topic, part: part))
        case .doc(let slug, let section):   open(.wikiDoc(slug: slug, section: section))
        }
    }

    private func open(_ node: NavNode) {
        model.nav.popToRoot()
        model.push(node)
    }
}
