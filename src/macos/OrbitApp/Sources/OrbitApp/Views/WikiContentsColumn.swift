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
    @Environment(AppModel.self) private var model
    #if os(macOS)
    /// The foot's Share opens the space's link panel, as the web column's Share button does.
    @State private var sharing = false
    #endif

    var body: some View {
        if let wiki = model.wiki {
            // A space with a confirmed plan reads by its documents; before one, by its topic articles.
            let docGroups = WikiDocLogic.readsByDocs(wiki.docsDirectory) ? wiki.docsDirectory.map(WikiDocLogic.directoryGroups) ?? [] : []
            List {
                ForEach(WikiContentsListLogic.columnRows(hasSpace: wiki.currentSpace != nil)) { row in
                    switch row {
                    case .head:
                        columnHead(wiki)
                    case .contents:
                        WikiContentsRows(groups: docGroups.isEmpty ? wiki.directory.map(WikiArticleLogic.directoryGroups) ?? [] : [],
                                         at: model.nav.wikiContentsAt, docGroups: docGroups,
                                         planPending: wiki.plan.map { WikiPlanLogic.pending($0, runnerOnline: model.wikiMaintenanceRunnerOnline) } ?? 0,
                                         macColumn: isMac, activityWaiting: wiki.waiting, openActivity: { open(.wikiActivity) },
                                         pick: select)
                    }
                }
            }
            .listStyle(.plain)
            .softTopEdgeEffect()
            #if os(macOS)
            // The web's column: no system row separators or striping, a foot of Settings and Share under it.
            .scrollContentBackground(.hidden)
            .safeAreaInset(edge: .bottom, spacing: 0) { macFoot }
            // The web's column starts 12pt further up than the list's own first row does: the space's name is 33
            // down the window there. The column's foot stays.
            .padding(.top, -12)
            .sheet(isPresented: $sharing) {
                if let baseURL = model.baseURL, let space = wiki.currentSpace {
                    ShareSheet(kind: .wiki, rootID: space.id, baseURL: baseURL, tokenStore: model.tokenStore) { _ in }
                }
            }
            #endif
            .navigationTitle("")
            #if os(iOS)
            .navigationBarTitleDisplayMode(.inline)
            #endif
            .task(id: wiki.currentSpace?.slug) {
                await wiki.loadDocsDirectory()
                await wiki.loadDirectory()
                await wiki.loadPlan()
            }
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
            // The web column's page title.
            WikiSpacePicker(space: space, spaces: wiki.spaces, title: .orbitPageTitle,
                            pick: { slug in
                                model.nav.popToRoot()
                                wiki.selectedSlug = slug
                            },
                            manage: { open(.wikiSettings) },
                            create: { wiki.creating = true })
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
        .padding(.vertical, 4)
        .listRowSeparator(.hidden)
    }

    private var isMac: Bool {
        #if os(macOS)
        true
        #else
        false
        #endif
    }

    #if os(macOS)
    /// `.wk-contents` foot: Settings and Share as bordered buttons under a hairline.
    private var macFoot: some View {
        VStack(spacing: 0) {
            Divider().overlay(OrbitTokens.Palette.borderSubtle)
            HStack(spacing: 8) {
                footButton(WikiModeCopy.settings, glyph: "gearshape") { open(.wikiSettings) }
                footButton(SharePanelCopy.share, glyph: "globe") { sharing = true }
                Spacer(minLength: 0)
            }
            .padding(12)
        }
        .background(OrbitTokens.Palette.bgBase)
    }

    private func footButton(_ title: String, glyph: String, _ action: @escaping () -> Void) -> some View {
        Button(action: action) {
            HStack(spacing: 6) {
                Image(systemName: glyph).font(.orbitSubtext)
                Text(title).font(.orbitSidebarLabel)
            }
            .foregroundStyle(OrbitTokens.Palette.text1)
            .padding(.horizontal, 12)
            .frame(height: 32)
            .overlay(RoundedRectangle(cornerRadius: OrbitTokens.Radius.row, style: .continuous)
                .strokeBorder(OrbitTokens.Palette.border, lineWidth: 1))
            .contentShape(Rectangle())
        }
        .buttonStyle(.plain)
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
