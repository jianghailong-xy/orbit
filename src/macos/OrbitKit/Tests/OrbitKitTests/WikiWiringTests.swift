import Foundation
import XCTest
@testable import OrbitKit

/// SwiftUI doesn't exist on Linux, so nothing here compiles the app shell. These hold the Wiki's
/// wiring to the source instead: the drawer's Wiki row and its amber number, the section's stack on
/// every shell — the phone's, and the wide shells' directory column and detail pane — the home page
/// drawing `WikiLogic.HomeBand` in order, the model's reads side by side without `async let`, the entry
/// page's inset-grouped sections and its actions, Review's answers stacked through `ApprovalActions`
/// with Accept on top, the `wiki.changed` route, and the `orbit-wiki:` card. Each check reads the slice
/// of the file it is about, so a match somewhere else can't pass it.
final class WikiWiringTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String {
            "OrbitApp/Sources/OrbitApp/\(path) wasn't found above this test. If it moved, point this check "
                + "at its new home — don't delete the check."
        }
    }

    /// Found by walking up from this file; never a skip, so the check can't go quiet when a file moves.
    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp")
                .appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: relative)
    }

    /// From the first `start` through the next `end` after it.
    private func slice(_ text: String, from start: String, to end: String) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`")
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    /// The text without its comment lines, which are free to talk about what the code must not do.
    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    private func assertOrder(_ text: String, _ literals: [String], _ what: String, line: UInt = #line) {
        let positions = literals.map { text.range(of: $0)?.lowerBound }
        XCTAssertFalse(positions.contains(nil),
                       "\(what): missing \(literals.filter { text.range(of: $0) == nil })", line: line)
        let found = positions.compactMap { $0 }
        XCTAssertEqual(found, found.sorted(), "\(what) is no longer in the order \(literals)", line: line)
    }

    // MARK: the drawer

    /// The rail's work rows lead with Projects, Tasks and the Wiki, and the Wiki gets its own row.
    func testTheDrawerDrawsAWikiRowAfterTasks() throws {
        let shell = code(try source("Views/CompactShell.swift"))
        // The work rows are one array (`DrawerWorkLogic.rows`), drawn by one ForEach; the Wiki is
        // dropped there as data from the server's answer, not by an `if` in the row builder.
        let rail = try slice(shell, from: "ForEach(DrawerWorkLogic.rows(", to: ".workspacesHeader")
        XCTAssertTrue(rail.contains("wiki: model.wiki?.shown == true"),
                      "the Wiki's visibility is the server's answer, carried into the row array")
        XCTAssertTrue(rail.contains("case .wiki:"), "the Wiki's section is drawn by its own row")
        XCTAssertTrue(rail.contains("wikiRow"), "the Wiki's row opens the section")
        XCTAssertTrue(shell.contains(".task { await model.wiki?.loadSpaces() }"),
                      "the drawer reads the spaces that its number counts")
    }

    /// The wiki off for this account (404 WIKI_DISABLED on the spaces read) is an answer the model
    /// keeps, not a failure: the drawer — the iPad sidebar is the same rail — draws no Wiki row, and
    /// the section, reached by a link or kept from before, says the web's sentence instead of offering
    /// a retry.
    func testTheWikiOffForThisAccountDrawsNoRowAndSaysWhy() throws {
        let model = code(try source("WikiModel.swift"))
        XCTAssertTrue(model.contains("var shown: Bool { WikiLogic.shown(spacesState, disabled: disabled) }"))
        let spaces = try slice(model, from: "func loadSpaces() async {", to: "func loadHome() async {")
        assertOrder(spaces, ["assignIfChanged(\\.spaces, try await api.wikiSpaces())",
                             "assignIfChanged(\\.disabled, false)",
                             "assignIfChanged(\\.spacesState, spacesState.afterSuccess())",
                             "} catch let error where WikiLogic.isDisabled(error) {", "} catch {",
                             "assignIfChanged(\\.spacesState, spacesState.afterFailure())"],
                    "the spaces read")
        let answer = try slice(spaces, from: "} catch let error where WikiLogic.isDisabled(error) {", to: "} catch {")
        XCTAssertTrue(answer.contains("assignIfChanged(\\.disabled, true)"))
        XCTAssertTrue(answer.contains("assignIfChanged(\\.spacesState, spacesState.afterSuccess())"),
                      "WIKI_DISABLED is an answer, not a failure to retry")
        let entry = try slice(model, from: "func loadEntry(_ id: String) async {", to: "private func articlesSpace()")
        assertOrder(entry, ["} catch let error where WikiLogic.isDisabled(error) {",
                            "assignIfChanged(\\.disabled, true)",
                            "} catch APIError.http(let status, _) where status == 404 {"], "an entry's read")

        let screens = code(try source("Views/WikiScreens.swift"))
        let placeholder = try slice(screens, from: "struct WikiHomePlaceholder: View {",
                                    to: "struct WikiDetailPane: View {")
        assertOrder(placeholder, ["if wiki.disabled {", "WikiDisabledNote()", "} else if state.lastLoadFailed {"],
                    "the home's placeholder")
        let note = try slice(screens, from: "struct WikiDisabledNote: View {", to: "struct WikiContentsScreen: View {")
        XCTAssertTrue(note.contains("description: Text(WikiCopy.disabledNote(l10n))"))
        let pane = try slice(screens, from: "struct WikiDetailPane: View {", to: "struct WikiDisabledNote: View {")
        XCTAssertTrue(pane.contains("} else if model.wiki?.disabled == true {\n            WikiDisabledNote()"))
        let entryPage = try slice(screens, from: "struct WikiEntryView: View {", to: ".task { await wiki.loadEntry(entryID) }")
        assertOrder(entryPage, ["if wiki.disabled {", "WikiDisabledNote()", "} else if let detail = wiki.detail(entryID) {"],
                    "an entry's page")
    }

    /// The home's reads side by side through task handles — never `async let`, whose teardown iOS 27 can
    /// abort on (d22b276cc) — the principles by their own kind rather than picked out of the newest 200
    /// entries of every kind, and the plan's read beside them; Activity's five reads the same way, its
    /// decisions by kind; and not one `async let` left anywhere in the model.
    func testTheReadsGoSideBySideWithoutAsyncLet() throws {
        let model = code(try source("WikiModel.swift"))
        XCTAssertFalse(model.contains("async let"), "no sibling async let in the Wiki's model (d22b276cc)")
        let home = try slice(model, from: "func loadHome() async {", to: "func loadActivity() async {")
        for read in ["let spacesRead = Task { await loadSpaces() }",
                     "try await api.wikiEntries(spaceID: space.id, kind: .principle, limit: WikiLogic.principlesRead)",
                     "let docsRead = Task { try await api.wikiDocs(spaceID: space.id) }",
                     "let articlesRead = Task { try await api.wikiArticleDirectory(spaceID: space.id) }"] {
            XCTAssertTrue(home.contains(read), "the home no longer reads \(read)")
        }
        let homeCancels = try slice(home, from: "defer {", to: "}")
        for handle in ["spacesRead", "principlesRead", "docsRead", "articlesRead"] {
            XCTAssertTrue(homeCancels.contains("\(handle).cancel()"), "the home's \(handle) is not cancelled on the way out")
        }
        assertOrder(home, ["if articlesSpaceID == space.id {", "assignIfChanged(\\.homeSpaceID, space.id)",
                           "} catch {", "await spacesRead.value"],
                    "the content stored, then the head's numbers awaited, never cut short")
        let activity = try slice(model, from: "func loadActivity() async {", to: "func loadReview() async {")
        for read in ["let documentRead = Task { try await api.wikiSpace(space.id) }",
                     "let entriesRead = Task { try await api.wikiEntries(spaceID: space.id) }",
                     "try await api.wikiEntries(spaceID: space.id, kind: .decision, limit: WikiHomeContent.recentDecisionCount)",
                     "let timelineRead = Task { try await api.wikiTimeline(spaceID: space.id) }",
                     "let healthRead = Task { try await api.wikiHealth(spaceID: space.id) }"] {
            XCTAssertTrue(activity.contains(read), "Activity no longer reads \(read)")
        }
        let activityCancels = try slice(activity, from: "defer {", to: "}")
        for handle in ["documentRead", "entriesRead", "decisionsRead", "timelineRead", "healthRead"] {
            XCTAssertTrue(activityCancels.contains("\(handle).cancel()"), "Activity's \(handle) is not cancelled on the way out")
        }
        XCTAssertFalse(activity.contains("kind: .principle"), "the principles are the home's, not Activity's")
        let plan = try slice(model, from: "func loadPlan() async {", to: "func loadPlanVersion(")
        assertOrder(plan, ["let versionsRead = Task { try await api.wikiPlanVersions(spaceID: space.id) }",
                           "defer { versionsRead.cancel() }", "try? await versionsRead.value"], "the plan's versions beside it")
        // The home screen reads the plan beside the home, the same way.
        let screens = code(try source("Views/WikiScreens.swift"))
        let load = try slice(screens, from: "private func load(_ wiki: WikiModel) async {", to: "private func go(")
        assertOrder(load, ["let planRead = Task { await wiki.loadPlan() }", "defer { planRead.cancel() }",
                           "await wiki.loadHome()", "await planRead.value"], "the home's reads and the plan's")
        XCTAssertFalse(screens.contains("async let"), "no sibling async let in OrbitApp (d22b276cc)")
    }

    /// The amber number is written in amber and said as "3 waiting on you", and counts what the web
    /// sidebar counts: what waits on the owner across every space (`WikiSpaceLogic.waiting`). The Projects
    /// row, beside it, draws no number, as the web's Projects row draws none.
    func testTheWikiRowsAmberNumberIsWrittenLikeTheProjectsRows() throws {
        let shell = code(try source("Views/CompactShell.swift"))
        let projects = try slice(shell, from: "private var projectsRow: some View {", to: ".drawerRow()")
        let wiki = try slice(shell, from: "private var wikiRow: some View {", to: ".drawerRow()")
        for shared in ["pill(selected: selected)", "HStack(spacing: 12)", ".frame(width: 24)"] {
            XCTAssertTrue(projects.contains(shared), "the Projects row no longer writes \(shared)")
            XCTAssertTrue(wiki.contains(shared), "the Wiki row doesn't write \(shared) as the Projects row does")
        }
        for amber in ["if waiting > 0 {", "Text(\"\\(waiting)\")", ".font(.orbitMeta.weight(.semibold))",
                      ".foregroundStyle(.orange)"] {
            XCTAssertTrue(wiki.contains(amber), "the Wiki row no longer writes \(amber)")
        }
        XCTAssertFalse(projects.contains("waiting"), "the Projects row carries no count, as the web's has none")
        XCTAssertTrue(wiki.contains("let waiting = model.wiki?.waiting ?? 0"))
        XCTAssertTrue(wiki.contains(".accessibilityLabel(WikiCopy.waitingOnYou(waiting, l10n: l10n))"))
        XCTAssertEqual(WikiCopy.waitingOnYou(3), "3 waiting on you")
        XCTAssertTrue(wiki.contains("Image(systemName: AppSection.wiki.systemImage)"))
        XCTAssertTrue(wiki.contains("Text(AppSection.wiki.title(l10n: l10n))"))
        // A press is the Projects row's own: the section's destination (its root, unless it is the
        // one showing), and the drawer closes.
        XCTAssertTrue(projects.contains("open(.section(.projects))"))
        XCTAssertTrue(wiki.contains("open(.section(.wiki))"), "the row's press")
        let model = code(try source("WikiModel.swift"))
        XCTAssertTrue(model.contains("var waiting: Int { WikiSpaceLogic.waiting(spaces) }"))
        XCTAssertFalse(model.contains("proposalsToReview"), "the drawer no longer counts the proposals alone")
    }

    // MARK: the section

    /// The phone's Wiki stack: the home, then an entry or Review — pushed, never presented beside it.
    func testThePhonesWikiStack() throws {
        let shell = code(try source("Views/CompactShell.swift"))
        let stack = try slice(shell, from: "case .wiki:\n            NavigationStack(path: $model.nav.path) {",
                              to: "default:                      EmptyView()")
        XCTAssertTrue(stack.contains("WikiHomeView(rowNavigation: .push)"))
        XCTAssertTrue(stack.contains(".drawerToggle(open: openDrawer)"))
        // The entry page knows its shell pushes (a source row opens over it); the stack renders the
        // task page a source or a footnote pushes.
        XCTAssertTrue(stack.contains("case .wikiEntry(let entryID): WikiEntryView(entryID: entryID, rowNavigation: .push)"))
        XCTAssertTrue(stack.contains("case .taskDetail(let taskID): TaskDetailPage(taskID: taskID)"))
        XCTAssertTrue(stack.contains("case .wikiReview:             WikiReviewView()"))
        XCTAssertTrue(stack.contains("case .wikiActivity:           WikiActivityView()"))
        // An `orbit-wiki:` link in a phone's conversation pushes the entry over it.
        let agents = try slice(shell, from: "case .console(let sessionID, _):", to: "default:                         EmptyView()")
        XCTAssertTrue(agents.contains("case .wikiEntry(let entryID):       WikiEntryView(entryID: entryID, rowNavigation: .push)"))
    }

    /// The three-column shells (design §12.3, mock 32): the directory in the list column — the Contents
    /// sheet's rows, the row of the page on show lit — and in the detail pane whichever page is on top, the
    /// space's home when nothing is: no empty "pick something" pane.
    func testTheWideShellsRouteTheWiki() throws {
        let main = code(try source("Views/MainView.swift"))
        let content = try slice(main, from: "struct SectionContent: View {", to: "struct SectionDetail: View {")
        XCTAssertTrue(content.contains("case .wiki:\n            WikiContentsColumn()"))
        let detail = try slice(main, from: "struct SectionDetail: View {", to: "struct ComingSoon: View {")
        XCTAssertTrue(detail.contains("case .wiki:\n            WikiDetailPane()"))
        let pane = code(try slice(try source("Views/WikiScreens.swift"),
                                  from: "struct WikiDetailPane: View {", to: "// MARK: - one entry"))
        assertOrder(pane, ["model.selectedWikiEntryID", "WikiEntryView(entryID: id)", "model.nav.wikiReviewOnTop",
                           "WikiReviewView()", "model.nav.wikiActivityOnTop", "WikiActivityView()",
                           "model.nav.wikiSettingsOnTop", "WikiSettingsView()",
                           "} else if model.wiki?.disabled == true {", "} else {\n            WikiHomeView(rowNavigation: .selection)"],
                    "the detail pane")
        let own = try slice(pane, from: "struct WikiDetailPane: View {", to: "struct WikiDisabledNote: View {")
        XCTAssertFalse(own.contains("ContentUnavailableView"), "the detail pane's default is the home, not an empty state")
        let column = code(try source("Views/WikiContentsColumn.swift"))
        assertOrder(column, ["WikiContentsRows(groups:", "at: model.nav.wikiContentsAt, docGroups: docGroups,",
                             "WikiPlanLogic.pending($0, runnerOnline: model.wikiMaintenanceRunnerOnline)", "pick: select)"],
                    "the directory column's rows")
        let select = try slice(column, from: "private func select(_ pick: WikiContentsPick) {", to: "private func open(")
        assertOrder(select, ["case .home:                         model.nav.popToRoot()",
                             "case .browse:                       open(.wikiBrowse)",
                             "case .index:                        open(.wikiIndex)",
                             "case .plan:                         open(.wikiPlan(version: nil))",
                             "case .article(let topic, let part): open(.wikiArticle(topic: topic, part: part))",
                             "case .doc(let slug, let section):   open(.wikiDoc(slug: slug, section: section))"],
                    "a row's page, into the detail pane")
        let open = try slice(column, from: "private func open(_ node: NavNode) {", to: "\n    }")
        assertOrder(open, ["model.nav.popToRoot()", "model.push(node)"], "in place of whatever was there")
        let head = try slice(column, from: "private func head(", to: "private func select(")
        XCTAssertTrue(head.contains("WikiSpacePicker(space: space, spaces: wiki.spaces, title: .title3.weight(.semibold),"),
                      "the column's title is the space's name (board docs/mocks/wiki-rail-name B)")
        XCTAssertFalse(head.contains("WikiCopy.title"), "the column says Wiki again")
        assertOrder(column, ["WikiSpacePicker(space: space, spaces: wiki.spaces,", "model.nav.popToRoot()",
                             "wiki.selectedSlug = slug", "manage: { open(.wikiSettings) }"], "the column's space")
        // The Mac's home has no search line, so its column has it, and a result opens in the detail pane.
        assertOrder(column, ["columnHead(wiki)", "MacWikiSearchButton { searching = true }", "MacWikiSearchView(",
                             "openEntry: { open(.wikiEntry(entryID: $0)) }", "openSection: { open(.wikiDoc(slug: $0, section: $1)) })"],
                    "the Mac column's search")
        // The sheet and the column draw the same rows.
        let article = code(try source("Views/WikiArticleView.swift"))
        let sheet = try slice(article, from: "struct WikiContentsSheet: View {", to: "struct WikiContentsRows: View {")
        XCTAssertTrue(sheet.contains("WikiContentsRows(groups: groups, at: at, docGroups: docGroups, planPending: planPending, pick: choose)"))
        let app = code(try source("AppModel.swift"))
        let projection = try slice(app, from: "var selectedWikiEntryID: String? {", to: "var taskListsDirectoryPresented")
        XCTAssertTrue(projection.contains("get { nav.selectedWikiEntryID }"), "a read of the stack, not a copy")
        XCTAssertTrue(app.contains("case .wiki: return nav.sectionAtRoot"))
    }

    // MARK: the home page

    /// The home page draws `WikiLogic.HomeBand` in its own order (design §12.3.1, mocks 30 ③, 31 ① ③ ⑥ ⑦):
    /// under the head — the large title with the space beside it — the line and the search on the page's
    /// background, then the principles when there are any, the documents as grouped cards in the plan page's
    /// own rows, a category's unwritten documents folded into one row, Browse · A–Z at the foot; grey bars
    /// (`.redacted`) while the first read is out; and nothing of how the wiki is kept.
    func testTheHomePageDrawsTheBandsInOrder() throws {
        let page = code(try slice(try source("Views/WikiView.swift"),
                                  from: "struct WikiHomePage: View {", to: "struct WikiSpacePicker: View {"))
        assertOrder(page, ["ForEach(WikiLogic.HomeBand.allCases.filter { Self.underHead.contains($0) }, id: \\.self) { band in",
                           "ForEach(WikiLogic.HomeBand.allCases.filter { !Self.underHead.contains($0) }, id: \\.self) { band in"],
                    "the head's bands, then the home's")
        XCTAssertTrue(page.contains("private static let underHead: Set<WikiLogic.HomeBand> = [.state, .search]"))
        let bands = try slice(page, from: "private func band(_ band: WikiLogic.HomeBand) -> some View {",
                              to: "private var stateLine: some View {")
        assertOrder(bands, ["case .state:", "case .search:", "case .principles:", "case .documents:", "case .more:"],
                    "the bands' arms")
        XCTAssertTrue(bands.contains("if !principles.isEmpty { principlesBand }"), "no principle, no band")
        XCTAssertTrue(bands.contains("if documents.listed && !besideContents { more }"))
        for gone in ["reviewBanner", "recentDecisions", "recentlyChanged", "agentsUsed", "statusParts", "noPrinciples"] {
            XCTAssertFalse(page.contains(gone), "the home draws \(gone) again: that is Activity's")
        }
        let header = try slice(page, from: "private var header: some View {", to: "private func band(_ band: WikiLogic.HomeBand) -> some View {")
        // The space's name is the head (board docs/mocks/wiki-rail-name B); the bar takes it once the head scrolls away.
        assertOrder(header, ["WikiSpacePicker(space: space, spaces: spaces, title: .largeTitle.bold(), pick: actions.pickSpace, manage: actions.openSettings,",
                             "create: actions.createWiki)"],
                    "the header")
        XCTAssertFalse(header.contains("WikiCopy.title"), "the head says Wiki again")
        XCTAssertTrue(page.contains(".navigationTitle(besideContents || headerOnScreen ? \"\" : spaceName)"))
        XCTAssertTrue(page.contains("TextField(WikiCopy.searchPlaceholder(l10n), text: $search.query)"))
        XCTAssertTrue(page.contains("WikiSearchResults(run: search, openEntry: actions.openEntry, openSection: actions.openSection)"))
        XCTAssertTrue(page.contains(".redacted(reason: .placeholder)"), "grey bars while the first read is out")
        // The documents: a category a section, in the plan page's own rows, the rest folded.
        let category = try slice(page, from: "private func category(_ category: WikiDocLogic.HomeCategory) -> some View {",
                                 to: "private func topics(")
        assertOrder(category, ["ForEach(category.written) { doc in",
                               "WikiDocRow(mark: .number(doc.number), title: doc.title, line: doc.lead, lead: true, fresh: doc.fresh)",
                               "if let folded = WikiDocLogic.notWrittenRow(category, l10n: l10n) {", "WikiDocFoldedRow(text: folded, open: open)",
                               "ForEach(category.notWritten) { doc in", "line: WikiDocCopy.notWrittenShort(l10n), muted: true"],
                    "a category")
        let principles = try slice(page, from: "private var principlesBand: some View {", to: "private var documentsBand: some View {")
        assertOrder(principles, ["allPrinciples ? principles : Array(principles.prefix(WikiLogic.principlesShown))",
                                 "WikiDocRow(mark: .pin, title: entry.displayTitle,", "end: WikiLogic.shortDay(entry.validFrom) ?? \"\"",
                                 "Text(WikiCopy.principles(l10n))", "WikiBadge(text: WikiCopy.trustLabel(.owner, l10n: l10n), tone: .owner)",
                                 "WikiCopy.allPrinciples(principles.count, l10n: l10n)"], "the principles")
        let documents = try slice(page, from: "private var documentsBand: some View {", to: "private func category(")
        assertOrder(documents, ["case .loading:", "if failed { failure } else { skeleton }",
                                "case .categories(let categories, let nothingWritten):", "if nothingWritten { startCard }",
                                "ForEach(categories) { category in self.category(category) }", "case .topics(let groups):",
                                "case .start:\n            startCard"], "the documents band")
        let style = try slice(code(try source("Views/WikiView.swift")), from: "@ViewBuilder func wikiHomeListStyle() -> some View {", to: "#else")
        XCTAssertTrue(style.contains("self.listStyle(.insetGrouped)"), "grouped cards on iOS (mock 30 ③)")
        // The plan page draws its documents in the same row.
        let plan = code(try source("Views/WikiPlanView.swift"))
        let docRow = try slice(plan, from: "private func docRow(_ doc: WikiPlanLogic.ShownDoc, in shown: WikiPlanLogic.Shown) -> some View {",
                               to: "struct WikiDocRow<Extra: View>: View {")
        XCTAssertTrue(docRow.contains("WikiDocRow(mark: .number(doc.number), title: doc.title, line: doc.question, locked: doc.protected,"))
    }

    /// The bar's buttons in the web head's order — Contents, Activity, Settings — and Activity wearing the
    /// drawer's number in orange, said as "N waiting on you"; on a phone it pushes Activity, on the
    /// three-column shells it opens in the detail pane.
    func testTheHomesBarOpensActivityWithTheDrawersNumber() throws {
        let page = code(try slice(try source("Views/WikiView.swift"),
                                  from: "struct WikiHomePage: View {", to: "struct WikiBandActions {"))
        let toolbar = try slice(page, from: ".toolbar {", to: ".task(id: search.key) {")
        assertOrder(toolbar, ["Button(action: actions.openContents)", "Image(systemName: \"list.bullet\")",
                              "Button(action: actions.openActivity)", "WikiActivityGlyph(waiting: waiting)",
                              ".accessibilityLabel(WikiCopy.activity(l10n))",
                              ".accessibilityValue(waiting > 0 ? WikiCopy.waitingOnYou(waiting, l10n: l10n) : \"\")",
                              "Button(action: actions.openShare)", "WikiShareGlyph(live: shareLive)",
                              ".accessibilityLabel(SharePanelCopy.share)",
                              ".accessibilityValue(shareLive ? SharePanelCopy.liveLink : \"\")",
                              "Button(action: actions.openSettings)", "Image(systemName: \"gearshape\")"],
                    "the home's bar")
        let glyph = code(try slice(try source("Views/WikiView.swift"),
                                   from: "struct WikiActivityGlyph: View {", to: "let wikiMenuIconsDrawAmber"))
        assertOrder(glyph, ["Image(systemName: \"clock.arrow.circlepath\")", "if waiting > 0 {", "Text(\"\\(waiting)\")",
                            ".background(Color.orange, in: Capsule())"], "the Activity badge")
        let contents = try slice(toolbar, from: "if !besideContents {", to: "Button(action: actions.openActivity)")
        XCTAssertTrue(contents.contains("Button(action: actions.openContents)"), "beside the directory column, no Contents")
        let screens = code(try source("Views/WikiScreens.swift"))
        let home = try slice(screens, from: "struct WikiHomeView: View {", to: "struct WikiHomePlaceholder: View {")
        XCTAssertTrue(home.contains("waiting: wiki.currentSpaceWaiting,"), "the badge is this space's waiting count, from the same model")
        XCTAssertTrue(home.contains("besideContents: rowNavigation == .selection,"), "the detail pane's home has no head")
        XCTAssertTrue(home.contains("openActivity: { open(.wikiActivity) },"))
        // The globe opens the one Share panel on the space, and says whether the space has a link open.
        XCTAssertTrue(home.contains("openShare: { sharing = true },"))
        XCTAssertTrue(home.contains("ShareSheet(kind: .wiki, rootID: space.id, baseURL: baseURL, tokenStore: model.tokenStore)"))
        XCTAssertTrue(home.contains("shareLive: shareRead?.link.map { $0.state != .ended } ?? false,"))
        let globe = code(try slice(try source("Views/WikiView.swift"), from: "struct WikiShareGlyph: View {",
                                   to: "let wikiMenuIconsDrawAmber"))
        assertOrder(globe, ["if live {", "Image(systemName: \"globe\").foregroundStyle(Color.green)", "} else {"],
                    "the Share globe")
        let quiet = try XCTUnwrap(globe.components(separatedBy: "} else {").last)
        XCTAssertTrue(quiet.contains("Image(systemName: \"globe\")"), "with no link open, the globe is still there")
        XCTAssertFalse(quiet.contains(".foregroundStyle("), "with no link open, the globe is the bar's own colour")
        XCTAssertTrue(home.contains("case .push:      model.push(node)"))
        XCTAssertTrue(home.contains("case .selection: model.nav.replaceTop(with: node)"))
    }

    /// The space beside the title (§12.3.4): always a menu, one space or several — it is the way to New wiki… —
    /// of toggles — name, then the repository and documents under it, the amber number in the icon cell — with
    /// Manage spaces at the foot, into Wiki settings.
    func testTheSpaceIsAlwaysAPicker() throws {
        let picker = code(try slice(try source("Views/WikiView.swift"),
                                    from: "struct WikiSpacePicker: View {", to: "private extension View {"))
        XCTAssertTrue(picker.contains("let names = WikiSpaceLogic.names(spaces)"), "the repository's name, not the slug")
        XCTAssertFalse(picker.contains("spaces.count < 2"), "one space is a menu too: New wiki… lives in it")
        // Both looks — the head's title (board docs/mocks/wiki-rail-name B) and the capsule — open the space menu.
        for look in ["private func titled(", "private func capsule("] {
            let drawn = try slice(picker, from: look, to: "\n    }\n")
            XCTAssertTrue(drawn.contains("Menu {\n            menuRows(names)\n        } label: {"), "the space menu, \(look)")
        }
        let title = try slice(picker, from: "private func titled(", to: "private func menuRows(")
        XCTAssertTrue(title.contains(".font(font)") && title.contains("Image(systemName: \"chevron.down\")"),
                      "the name in the head's type, a small chevron after it")
        XCTAssertFalse(title.contains("Capsule()"), "the title is no capsule")
        let menu = try slice(picker, from: "private func menuRows(", to: "private func capsule(")
        assertOrder(menu, ["Toggle(isOn: Binding(get: { row.id == space.id },",
                           "pick(row.slug)", "Text(row.name)",
                           "if wikiMenuIconsDrawAmber, let symbol = row.waitingSymbol { wikiAmberSymbol(symbol) }",
                           "Text(row.subtitle(sayWaiting: !wikiMenuIconsDrawAmber))",
                           "Divider()", "Button(action: manage)",
                           "Label(WikiCopy.manageSpaces(l10n), systemImage: \"gearshape\")"], "the space menu")
        let amber = code(try source("Views/WikiView.swift"))
        XCTAssertTrue(amber.contains(".withTintColor(.systemOrange, renderingMode: .alwaysOriginal)"),
                      "the number keeps its amber in a menu row's icon cell")
    }

    /// Activity draws `WikiLogic.ActivityBand` in its order under Review's bar — the title and the space's
    /// name — its banners from `WikiSpaceLogic.activityBanners`, and marks what came after the reader last
    /// looked: the stamp read as the page opens, before it moves it, as the home moves it as it opens.
    func testActivityDrawsItsBandsInOrderAndWhatIsNew() throws {
        let view = code(try source("Views/WikiActivityView.swift"))
        let page = try slice(view, from: "struct WikiActivityPage: View {", to: "private struct WikiActivityBannerRow: View {")
        XCTAssertTrue(page.contains("ForEach(WikiLogic.ActivityBand.allCases, id: \\.self) { band in"))
        let bands = try slice(page, from: "private func band(_ band: WikiLogic.ActivityBand) -> some View {",
                              to: "private var newRows: Int")
        assertOrder(bands, ["case .status:", "case .reviewBanner, .planBanners:",
                            "ForEach(banners.filter { $0.band == band }) { banner in",
                            "case .runs:", "if content.health?.serverExecutes == true {",
                            "runsHeader", "Button { actions.openJob(job.id) } label: {",
                            "WikiRunListRow(row: WikiRunsLogic.row(job, now: now, l10n: l10n), tier: WikiRunsLogic.tier(job, l10n: l10n))", "rows.empty(WikiRunsCopy.none(l10n))",
                            "case .recentDecisions:", "case .recentlyChanged:",
                            "WikiCopy.newSinceLastLooked(newRows, l10n: l10n)", "rows.changeRow(item, new: isNew(item.at))",
                            "rows.runRow(changesetId, origin: origin, at: at, changes: items.count, new: isNew(at))",
                            "case .agentsUsed:"], "Activity's bands")
        XCTAssertFalse(bands.contains("principles"), "Principles are content, not Activity")
        assertOrder(page, [".navigationTitle(WikiCopy.activity(l10n))", "ToolbarItem(placement: .principal) { titleBlock }",
                           "Text(WikiCopy.activity(l10n)).font(.headline)", "Text(spaceName).font(.caption2)"], "Review's bar")
        XCTAssertTrue(page.contains("let parts = content.statusParts(now: now, narrow: narrow, l10n: l10n)"), "the status line")
        XCTAssertTrue(page.contains("Text(wikiStatusText(parts))"), "the status line")
        let screen = try slice(view, from: "struct WikiActivityView: View {", to: "private func name(of space:")
        assertOrder(screen, [".task(id: wiki.currentSpace?.slug) {", "seen = wiki.seenBefore(slug)", "wiki.moveSeen(slug)",
                             "await wiki.loadPlan()"], "the stamp, read before it moves")
        // The server's runs are read with the page, and again every few seconds while one is on its way.
        assertOrder(screen, ["TimelineView(.periodic(from: .now, by: wiki.jobsUnderWay ? 5 : 60)) { context in",
                             "seen: seen, jobs: wiki.currentJobs, now: context.date, actions: actions(wiki))",
                             "await wiki.loadDocsDirectory()", "await wiki.loadJobs()",
                             "while !Task.isCancelled, wiki.jobsUnderWay {", "await VisibilityGate.app.pause(5)",
                             ".refreshable {"], "Activity's runs, read and read again")
        XCTAssertTrue(view.contains("openJob: { id in model.push(.wikiJob(jobID: id)) }"), "a run's row opens its page")
        let header = try slice(page, from: "private var runsHeader: some View {", to: "private var newRows: Int")
        assertOrder(header, ["Text(WikiRunsCopy.runs(l10n))", "if let model = content.health?.systemModel {",
                             "Text(WikiRunsCopy.systemModelLabel(model.model, l10n: l10n))", "WikiModelStateText(model: model)"],
                    "the Runs band's head: the System model and its state, never where it answers")
        XCTAssertTrue(view.contains("WikiSpaceLogic.activityBanners(spaces: wiki.spaces, current: space, plans: plans,"))
        XCTAssertTrue(view.contains("case .review:\n            model.push(.wikiReview)"), "the first banner opens Review")
        XCTAssertFalse(view.contains("async let"), "no sibling async let in OrbitApp (d22b276cc)")
        let screens = code(try source("Views/WikiScreens.swift"))
        let home = try slice(screens, from: "struct WikiHomeView: View {", to: "struct WikiHomePlaceholder: View {")
        assertOrder(home, [".task(id: wiki.currentSpace?.slug) {", "seen = wiki.seen(slug)", "wiki.moveSeen(slug)",
                           "await load(wiki)"], "the home reads the stamp, then moves it, as it opens")
        let model = code(try source("WikiModel.swift"))
        let seen = try slice(model, from: "func seenBefore(_ slug: String) -> Double {", to: "func loadSpaces() async {")
        assertOrder(seen, ["WikiSeenLog.key(space: slug)", "seenLog.seenBefore(key, stored: UserDefaults.standard.double(forKey: key))",
                           "func moveSeen(_ slug: String, at date: Date = Date()) {",
                           "seenLog.move(key, at: now, stored: UserDefaults.standard.double(forKey: key))",
                           "UserDefaults.standard.set(now, forKey: key)"], "the stamp in UserDefaults")
    }

    /// A server run's page (mock 35 ⑤): pushed from Activity's Runs band in both shells; where it stands and the
    /// line under its log, then its calls — each one's state, how long it waited and ran, its tokens and its error
    /// — read again while the run is on its way. A server run has no task and no session, so nothing on the page
    /// opens one; the run is read from the space's jobs, matched by its storage key.
    func testAServerRunHasItsOwnPageAndLinksToNoSession() throws {
        let view = code(try source("Views/WikiJobView.swift"))
        let page = try slice(view, from: "struct WikiJobPage: View {", to: "struct WikiJobView: View {")
        assertOrder(page, ["let row = WikiRunsLogic.row(job, now: now, l10n: l10n)", "Text(wikiRunStateLine(row, font: .orbitProse))", "Text(row.when)",
                           "Text(WikiRunsLogic.foot(job, l10n: l10n))", "if !job.requests.isEmpty {", "ForEach(job.requests) { call in",
                           "WikiCallListRow(row: WikiRunsLogic.callRow(call, now: now, l10n: l10n))", "Text(WikiRunsCopy.callsTitle(l10n))",
                           "Text(\"\\(job.calls.total)\")", ".navigationTitle(row.kind)"], "a run's page")
        let call = try slice(view, from: "struct WikiCallListRow: View {", to: "struct WikiJobPage: View {")
        assertOrder(call, ["Text(row.call)", "Text(row.state)", "[row.retries, row.line.isEmpty ? nil : row.line]",
                           "if let error = row.error {", "Text(error)"], "a call's row")
        let line = try slice(view, from: "func wikiRunStateLine(_ row: WikiRunRow, font: Font) -> AttributedString {",
                             to: "struct WikiRunListRow: View {")
        for piece in ["= font.weight(.semibold)", "case .warn: line[Colour.self] = Color.orange",
                      "case .error: line[Colour.self] = Color.red", "line += AttributedString(\" · \\(row.text)\")"] {
            XCTAssertTrue(line.contains(piece), "a run's state line lost \(piece)")
        }
        let screen = try slice(view, from: "struct WikiJobView: View {", to: "\n}\n")
        assertOrder(screen, ["if let job = wiki.job(jobID) {", "TimelineView(.periodic(from: .now, by: 5)) { context in",
                             "WikiJobPage(job: job, now: context.date)", ".task(id: jobID) {", "await wiki.loadJobs()",
                             "while !Task.isCancelled, wiki.jobsUnderWay {", ".refreshable { await wiki.loadJobs() }"],
                    "the run read, and read again while it is on its way")
        for link in ["openSession", ".session(", "taskDetail", "openFromConversation"] {
            XCTAssertFalse(view.contains(link), "a server run links to no session or task (\(link))")
        }
        let shell = code(try source("Views/CompactShell.swift"))
        XCTAssertTrue(shell.contains("case .wikiJob(let jobID):     WikiJobView(jobID: jobID)"), "the phone pushes the run's page")
        let screens = code(try source("Views/WikiScreens.swift"))
        let pane = try slice(screens, from: "struct WikiDetailPane: View {", to: "struct WikiDisabledNote: View {")
        assertOrder(pane, ["model.nav.selectedWikiRunID", "WikiRunView(changesetID: run)", "model.nav.selectedWikiJobID",
                           "WikiJobView(jobID: job).id(job)"], "the wide shells' detail pane")
        let model = code(try source("WikiModel.swift"))
        let jobs = try slice(model, from: "func loadJobs() async {", to: "func loadSystemModel() async {")
        assertOrder(jobs, ["guard let space = currentSpace else {", "try await api.wikiJobs(spaceID: space.id)",
                           "guard currentSpace?.id == space.id else { return }",
                           "} catch APIError.http(let status, _) where status == 404 {",
                           "PublicID.storageKey(jobs.spaceId) == PublicID.storageKey(space.id)",
                           "PublicID.storageKey($0.id) == PublicID.storageKey(id)",
                           "$0.state == .queued || $0.state == .running || $0.state == .waiting"], "the space's runs")
        let system = try slice(model, from: "func loadSystemModel() async {", to: "func loadReview() async {")
        assertOrder(system, ["try await api.wikiSystemModel()", "} catch APIError.http(let status, _) where status == 404 {",
                             "systemModel?.executor?.serverExecutes == true ? systemModel : nil"],
                    "the System model, the settings page's only while the server runs the wiki")
        // The plan names the System model as its drafter whoever asks (owner's call 2026-10-08): it reads no executor.
        XCTAssertFalse(system.contains("var serverExecutes: Bool {"), "nothing but the settings page reads the executor")
        let docScreens = code(try source("Views/WikiDocScreens.swift"))
        let planScreen = try slice(docScreens, from: "struct WikiPlanScreen: View {", to: "private func content(_ wiki: WikiModel) -> some View {")
        assertOrder(planScreen, ["await wiki.loadPlan()", "await wiki.loadDocsDirectory()"], "the plan screen's own reads")
        XCTAssertFalse(planScreen.contains("loadSystemModel"), "the plan screen has no executor to read")
        let planView = code(try source("Views/WikiPlanView.swift"))
        XCTAssertFalse(planView.contains("serverExecutes"), "the plan page draws no runner's sentence to choose between")
    }

    /// Coming into the Wiki from another section opens the space bound to the workspace the reader was in,
    /// else the last one looked at (`orbit.wiki.space`), else the most written — chosen once the spaces are in.
    func testComingIntoTheWikiChoosesItsSpace() throws {
        let app = code(try source("AppModel.swift"))
        let setter = try slice(app, from: "var selectedSection: AppSection {", to: "tasks?.setSectionActive")
        assertOrder(setter, ["if newValue == .wiki && nav.section != .wiki { wiki?.open(fromWorkspace: workspaceInView) }",
                             "nav.section = newValue"], "where the reader came from, read before the switch")
        let inView = try slice(app, from: "private var workspaceInView: String? {", to: "private func coordinatorWorkspaceID(")
        XCTAssertTrue(inView.contains("WikiSpaceLogic.workspaceInView(nav, agentID: selectedAgentID,"))
        let coordinator = try slice(app, from: "private func coordinatorWorkspaceID(ofProject projectID: String) -> String? {",
                                    to: "var atDestinationRoot: Bool")
        assertOrder(coordinator, ["projects?.detail(projectID).document?.coordinatorWorkspaceId",
                                  "$0.projectMembership?.role == .coordinator"], "a project's coordinator workspace")
        let model = code(try source("WikiModel.swift"))
        XCTAssertTrue(model.contains("private static let spaceKey = \"orbit.wiki.space\""))
        let choose = try slice(model, from: "func open(fromWorkspace workspaceID: String?) {", to: "func seenBefore(_ slug: String) -> Double {")
        assertOrder(choose, ["fromWorkspaceID = workspaceID", "choosing = true", "chooseSpace()",
                             "guard choosing, spacesState.hasLoaded else { return }",
                             "WikiSpaceLogic.defaultSpace(spaces, workspaceID: fromWorkspaceID, lastSlug: selectedSlug)",
                             "selectedSlug = space.slug"], "the choice")
        let spaces = try slice(model, from: "func loadSpaces() async {", to: "func loadHome() async {")
        assertOrder(spaces, ["assignIfChanged(\\.spacesState, spacesState.afterSuccess())", "chooseSpace()",
                             "} catch let error where WikiLogic.isDisabled(error) {"],
                    "chosen once the spaces read answers")
    }

    /// macOS's source list draws no Wiki row for an account the server has the wiki off for, as the drawer
    /// and the iPad's sidebar draw none — and reads the spaces that say so.
    func testTheMacSidebarDrawsNoWikiRowWithoutTheWiki() throws {
        let main = code(try source("Views/MainView.swift"))
        let sidebar = try slice(main, from: "struct SectionSidebar: View {", to: "struct AccountFooter: View {")
        // The answer is DATA in the one snapshot now (`SidebarSectionRow`), not an `if` around the
        // List's row builder — the shape beta.242 crashed in.
        XCTAssertTrue(sidebar.contains("AgentListLogic.sidebarSections("))
        XCTAssertTrue(sidebar.contains("wiki: model.wiki?.shown == true"))
        XCTAssertTrue(sidebar.contains("ForEach(sections) { row in"))
        XCTAssertTrue(sidebar.contains(".task { await model.wiki?.loadSpaces() }"))
    }

    // MARK: one entry

    /// Inset-grouped, the sections in `WikiLogic.EntrySection` order, and Edit beside a ⋯ menu that
    /// holds Supersede…, Retire… (destructive), then Copy link.
    func testTheEntryPage() throws {
        let view = code(try source("Views/WikiView.swift"))
        let page = code(try slice(try source("Views/WikiView.swift"),
                                  from: "struct WikiEntryPage: View {", to: "// MARK: - Review"))
        XCTAssertTrue(page.contains("ForEach(WikiLogic.EntrySection.allCases, id: \\.self) { section in"))
        XCTAssertTrue(page.contains(".wikiEntryListStyle()"))
        XCTAssertTrue(view.contains("self.listStyle(.insetGrouped)"), "grouped cards on iOS")
        let toolbar = try slice(page, from: ".toolbar {", to: "private var head: some View {")
        assertOrder(toolbar, ["Button(WikiCopy.edit(l10n), action: actions.edit)", "OrbitMenu(",
                              "OrbitMenuAction(WikiCopy.supersede(l10n), systemImage:",
                              "OrbitMenuAction(WikiCopy.retire(l10n), systemImage:", "role: .destructive, action: actions.retire)",
                              "OrbitMenuAction(WikiCopy.copyLink(l10n), systemImage:", "\"ellipsis\""],
                    "the entry's actions")
        let sections = try slice(page, from: "private func section(_ section: WikiLogic.EntrySection) -> some View {",
                                 to: "private func countedHeader")
        assertOrder(sections, ["case .details:", "case .sources:", "case .anchors:", "case .whereUsed:", "case .history:"],
                    "the sections' arms")
        XCTAssertTrue(sections.contains("Text(WikiCopy.anchorsNote(l10n))"), "the anchors' footnote")
        // The forms those actions open write through the model, one owner write each.
        let screens = code(try source("Views/WikiScreens.swift"))
        for write in ["await wiki.edit(detail.entry, title: title, summary: summary)",
                      "await wiki.supersede(detail.entry, title: title, summary: summary)",
                      "await wiki.retire(entry, reason: why)"] {
            XCTAssertTrue(screens.contains(write), "the entry page no longer writes \(write)")
        }
    }

    // MARK: Review

    /// One card at a time with its position, and the card's answers through the approval cards' own
    /// stack — `VStack(spacing: 10)` on iOS — Accept first, then Edit, then Reject▾; Retire then Keep; a challenge's
    /// Keep, Amend…, Retire…, none of them filled.
    func testReviewAnswersThroughApprovalActionsAcceptFirst() throws {
        let approvals = code(try source("Views/ApprovalCards.swift"))
        let stack = try slice(approvals, from: "struct ApprovalActions<Content: View>: View {", to: "#endif")
        XCTAssertTrue(stack.contains("#if os(iOS)\n        VStack(spacing: 10) { content() }"),
                      "ApprovalActions stacks full width on iOS")
        let view = code(try source("Views/WikiView.swift"))
        let card = code(try slice(try source("Views/WikiView.swift"),
                                  from: "struct WikiReviewCard: View {", to: "/// The op's chip and the kind"))
        let answers = try slice(card, from: "ApprovalActions {", to: ".disabled(busy)")
        assertOrder(answers, ["Text(WikiCopy.reviewRetire(l10n))", "Text(WikiCopy.keep(l10n))",
                              "Text(WikiModeCopy.reconfirm(l10n))", "Text(WikiModeCopy.amendAnswer(l10n))",
                              "Text(WikiModeCopy.retireAnswer(l10n))",
                              "Text(WikiCopy.accept(l10n))", "Text(WikiCopy.reviewEdit(l10n))", "Text(WikiCopy.reject(l10n))"],
                    "a card's answers — a challenge's between a retirement's and the rest")
        XCTAssertTrue(answers.contains("actions.decide(card, .reject, .notTrue)"), "Keep is a rejection as Not true")
        XCTAssertTrue(answers.contains("OrbitMenuSection(WikiCopy.rejectReasonFoot(l10n))"))
        XCTAssertTrue(answers.contains("for reason in WikiRejectReason.allCases"))
        XCTAssertEqual(answers.components(separatedBy: ".approvalActionLabel()").count - 1, 8,
                       "every answer spans the card, as the approval cards' do")
        let challenge = try slice(answers, from: "} else if isChallenge {", to: "} else {")
        XCTAssertTrue(challenge.contains("actions.decide(card, .reconfirm, nil)"), "Keep is the wire's reconfirm")
        XCTAssertFalse(challenge.contains(".borderedProminent"), "a challenge proposes no answer, so none is filled")
        XCTAssertEqual(challenge.components(separatedBy: ".buttonStyle(.bordered)").count - 1, 3)
        // Amend… only for a kind that can be amended (a decision is superseded, never amended).
        let amend = try slice(challenge, from: "if WikiModeLogic.amendable(WikiLogic.cardKind(card, entry: entry)) {",
                              to: "Text(WikiModeCopy.amendAnswer(l10n))")
        XCTAssertTrue(amend.contains("actions.amend(card)"))
        // Retire… is the destructive one, and asks first: it opens the dialog rather than deciding.
        let retire = try slice(challenge, from: "Button(role: .destructive) { actions.retire(card) } label: {",
                               to: "Text(WikiModeCopy.retireAnswer(l10n))")
        XCTAssertFalse(retire.isEmpty)
        // …and red on the Mac too, where a bordered button's destructive role keeps the plain label colour.
        let retireLabel = try slice(challenge, from: "Text(WikiModeCopy.retireAnswer(l10n))", to: ".buttonStyle(.bordered)")
        assertOrder(retireLabel, ["#if os(macOS)", ".foregroundStyle(.red)", "#endif"], "Retire… is red on the Mac")
        XCTAssertFalse(challenge.contains("actions.decide(card, .retire"), "Retire… decides straight from the card")
        let accept = try slice(answers, from: "Text(WikiCopy.accept(l10n))", to: "Text(WikiCopy.reviewEdit(l10n))")
        XCTAssertTrue(accept.contains(".buttonStyle(.borderedProminent)"), "Accept is the one filled answer")
        let page = try slice(view, from: "struct WikiReviewPage: View {", to: "struct WikiReviewCard: View {")
        XCTAssertTrue(page.contains("Text(WikiCopy.ofCount(at + 1, count, l10n: l10n))"), "1 of N")
        XCTAssertTrue(page.contains(".pickerStyle(.segmented)"))
        XCTAssertTrue(page.contains("WikiLogic.clampedIndex(index, count: visible.count)"))
        let screens = code(try source("Views/WikiScreens.swift"))
        XCTAssertTrue(screens.contains("await wiki.decide(card, action, reason: reason)"))
    }

    /// A challenge's card says what each answer does above them (the After row), and its Retire… opens the entry
    /// page's own dialog — the note that it cannot be undone, the challenge's reason filled in, Cancel first, Retire
    /// destructive and only with a reason — whose reason goes with the decide as its note. Once the card on show
    /// changes, the page goes back to its top, so the next card shows from its head (docs/mocks/wiki-challenge-answers).
    func testAChallengesRetireAsksFirstAndTheNextCardShowsFromItsTop() throws {
        let view = code(try source("Views/WikiView.swift"))
        let card = code(try slice(try source("Views/WikiView.swift"),
                                  from: "struct WikiReviewCard: View {", to: "/// The op's chip and the kind"))
        let afterRow = try slice(card, from: "if isRetire { retireFields } else { content }", to: "ApprovalActions {")
        assertOrder(afterRow, ["if isChallenge {", "labelled(WikiCopy.afterLabel(l10n),",
                               "WikiModeLogic.challengeAfter(kind: WikiLogic.cardKind(card, entry: entry), l10n: l10n).map(afterText)"],
                    "a challenge's After row, after the content and above the answers")
        let after = try slice(view, from: "private func afterText(_ line: WikiModeLogic.AfterLine) -> Text {", to: "}")
        assertOrder(after, ["Text(line.answer).bold()", "line.destructive ? Color.red : nil", "Text(\" · \" + line.effect)"],
                    "an After line: the answer's word bold, Retire's red, then what it does")
        let actions = try slice(view, from: "struct WikiReviewActions {", to: "struct WikiReviewPage: View {")
        XCTAssertTrue(actions.contains("var retire: (WikiLogic.ReviewCard) -> Void = { _ in }"))

        let screens = code(try source("Views/WikiScreens.swift"))
        let review = try slice(screens, from: "struct WikiReviewView: View {", to: "private struct WikiChallengeAmendForm: View {")
        let dialog = try slice(review, from: ".alert(WikiCopy.retire(l10n), isPresented:", to: "Text(WikiCopy.retireNote(l10n))")
        assertOrder(dialog, ["presenting: retiring) { card in",
                             "TextField(WikiCopy.reasonPlaceholder(l10n), text: $retireReason)",
                             "Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel)",
                             "Button(WikiCopy.retireConfirm(l10n), role: .destructive) {",
                             "await wiki.decide(card, .retire, note: why)",
                             "finish(answer, card: card, action: .retire)",
                             ".disabled(retireReason.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty)",
                             "Text(WikiCopy.retireNote(l10n))"], "a challenge's Retire… dialog")
        let open = try slice(review, from: "retire: { card in", to: "retiring = card")
        XCTAssertTrue(open.contains("retireReason = card.op.payload?[\"reason\"]?.stringValue ?? \"\""),
                      "the dialog opens with the challenge's own reason")
        // The entry page's dialog is the same one: its note, its field and its two buttons.
        let entry = try slice(screens, from: ".alert(WikiCopy.retire(l10n), isPresented: $retiring) {", to: "Text(WikiCopy.retireNote(l10n))")
        for part in ["TextField(WikiCopy.reasonPlaceholder(l10n), text: $reason)", "Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel)",
                     "Button(WikiCopy.retireConfirm(l10n), role: .destructive) {"] {
            XCTAssertTrue(entry.contains(part), "the entry page's Retire… dialog lost \(part)")
        }

        let model = code(try source("WikiModel.swift"))
        let decide = try slice(model, from: "func decide(_ card: WikiLogic.ReviewCard,", to: "func loadEntriesNamed(")
        XCTAssertTrue(decide.contains("edited: WikiEntryChanges? = nil, note: String? = nil) async -> String? {"))
        XCTAssertTrue(decide.contains("WikiDecision(opId: card.op.id, action: action,"))
        XCTAssertTrue(decide.contains("edited: edited, reason: reason, note: note)"), "the note rides on the decision")

        let page = try slice(view, from: "struct WikiReviewPage: View {", to: "struct WikiReviewCard: View {")
        assertOrder(page, ["ScrollViewReader { proxy in", "ScrollView {", ".padding(16)", ".id(Self.top)",
                           ".onChange(of: shownCardID) { _, _ in proxy.scrollTo(Self.top, anchor: .top) }"],
                    "the next card from the top of the page")
        XCTAssertTrue(page.contains("WikiLogic.clampedIndex(index, count: visible.count).map { visible[$0].id }"),
                      "the card on show, by the id its view is keyed on")
    }

    /// A decide's answer is read, not dropped. The server answers 200 for an op it could not apply too —
    /// recorded `conflict` (the entry moved past it, or is no longer active) or `withdrawn` — and that
    /// comes back as the refusal: the card is not put in `answered`, the queue is read again, and the
    /// caller says it where it says any refusal, never "Accepted" (`WikiDecisionRefusalTests`).
    func testADecideReadsWhatTheServerRecorded() throws {
        let model = code(try source("WikiModel.swift"))
        let decide = try slice(model, from: "func decide(_ card: WikiLogic.ReviewCard,", to: "func loadEntriesNamed(")
        XCTAssertFalse(decide.contains("_ = try await api.decideWikiChangeset("), "a decide drops the server's answer")
        XCTAssertTrue(decide.contains("answer = try await api.decideWikiChangeset("))
        let refused = try slice(decide, from: "if let refusal = WikiLogic.decisionRefusal(", to: "answered.insert(card.op.id)")
        assertOrder(refused, ["WikiLogic.recordedDecision(answer, opID: card.op.id)", "op: card.op.op, action: action, l10n: l10n)",
                              "await reloadAfterWrite()", "return refusal", "answered.insert(card.op.id)"],
                    "a refusal the server recorded, ahead of the card leaving the queue")
    }

    /// Edit's form and a challenge's Amend form keep a refusal in the form, beside the words it is about —
    /// one the server recorded as much as one it threw — and float only an answer that landed. The page's
    /// alert is no place for it: the form's sheet is over the page.
    func testReviewsFormsKeepTheirRefusalInTheForm() throws {
        let screens = code(try source("Views/WikiScreens.swift"))
        let view = try slice(screens, from: "struct WikiReviewView: View {", to: "private struct WikiChallengeAmendForm: View {")
        for (sheet, action) in [(".sheet(item: $editing) { card in", ".edit"), (".sheet(item: $amending) { card in", ".amend")] {
            let answer = try slice(view, from: sheet, to: "return answer")
            assertOrder(answer, ["let answer = await wiki.decide(card, \(action), edited: edited)",
                                 "if answer == nil { landed(card, action: \(action), renamed: edited.title) }",
                                 "return answer"], "the \(action) form's answer")
            XCTAssertFalse(answer.contains("finish("), "the \(action) form's refusal goes to the page's alert")
        }
        let amendStart = try XCTUnwrap(screens.range(of: "private struct WikiChallengeAmendForm: View {"))
        let editStart = try XCTUnwrap(screens.range(of: "private struct WikiProposalForm: View {"))
        let forms = ["a challenge's Amend": String(screens[amendStart.lowerBound..<editStart.lowerBound]),
                     "Edit's": String(screens[editStart.lowerBound...])]
        for (name, form) in forms {
            XCTAssertTrue(form.contains("let submit: (WikiEntryChanges) async -> String?"), "\(name) form")
            XCTAssertTrue(form.contains("@State private var refusal: String?"), "\(name) form")
            assertOrder(form, ["if let refusal {", "Text(refusal)", ".foregroundStyle(.red)"], "\(name) form's refusal")
            let submitted = try slice(form, from: "refusal = await submit(", to: "if refusal == nil { dismiss() }")
            XCTAssertTrue(submitted.contains("saving = false"), "\(name) form stays open on a refusal")
        }
    }

    /// Alerts say which write failed, while their message remains the server's reason.
    func testWikiFailureAlertsNameTheActionAndKeepTheReason() throws {
        let settings = code(try source("Views/WikiSettingsView.swift"))
        XCTAssertTrue(settings.contains(".alert(WikiCopy.settingsSaveFailed(l10n), isPresented:"))
        XCTAssertTrue(settings.contains("Text(notice ?? \"\")"))

        let run = code(try source("Views/WikiRunView.swift"))
        let revert = try slice(run, from: "if let answer = await wiki.revert(changeset) {", to: "} else {")
        assertOrder(revert, ["noticeTitle = WikiCopy.runRevertFailed(l10n)", "notice = answer"], "a failed revert")
        let reject = try slice(run, from: "if let answer = await wiki.reject(id, reason: reason) {", to: "} else {")
        assertOrder(reject, ["noticeTitle = WikiCopy.entryRejectFailed(l10n)", "notice = answer"], "a failed rejection")
        XCTAssertTrue(run.contains(".alert(noticeTitle, isPresented:"))
        XCTAssertTrue(run.contains("Text(notice ?? \"\")"))

        let plan = code(try source("Views/WikiDocScreens.swift"))
        let draft = try slice(plan, from: "private func redraft(", to: "private func confirm(")
        XCTAssertTrue(draft.contains("noticeTitle = failure ?? WikiCopy.planDraftFailed(l10n)"))
        assertOrder(draft, ["noticeTitle = failure ?? WikiCopy.planDraftFailed(l10n)", "notice = refusal"], "a failed plan draft")
        XCTAssertTrue(plan.contains("redraft(wiki, words, failure: WikiCopy.planRedraftFailed(l10n))"))
        let confirm = try slice(plan, from: "private func confirm(", to: "private func accept(")
        XCTAssertTrue(confirm.contains("noticeTitle = WikiCopy.planConfirmFailed(l10n)"))
        let accept = try slice(plan, from: "private func accept(", to: "private func reject(")
        XCTAssertTrue(accept.contains("noticeTitle = edit ? WikiCopy.changeEditFailed(l10n) : WikiCopy.changeAcceptFailed(l10n)"))
        let changeReject = try slice(plan, from: "private func reject(", to: "private func save(")
        XCTAssertTrue(changeReject.contains("noticeTitle = WikiCopy.changeRejectFailed(l10n)"))
        XCTAssertTrue(plan.contains(".alert(noticeTitle, isPresented:"))
        XCTAssertTrue(plan.contains("Text(notice ?? \"\")"))

        let screens = code(try source("Views/WikiScreens.swift"))
        let entry = try slice(screens, from: "struct WikiEntryView: View {", to: "private struct WikiEntryForm: View {")
        for title in ["entrySaveFailed", "entrySupersedeFailed", "entryRetireFailed", "entryConfirmFailed", "entryRejectFailed"] {
            XCTAssertTrue(entry.contains("WikiCopy.\(title)"), "the entry's failure lost \(title)")
        }
        XCTAssertTrue(entry.contains(".alert(noticeTitle, isPresented:"))
        assertOrder(entry, ["noticeTitle = failure", "notice = answer"], "an entry's refusal")
        XCTAssertTrue(screens.contains(".alert(WikiCopy.decideFailed(l10n), isPresented:"))

        let model = code(try source("WikiModel.swift"))
        let reason = try slice(model, from: "private static func refusal(_ error: Error) -> String {", to: "private func reloadAfterWrite()")
        XCTAssertTrue(reason.contains("return message"), "server words remain the alert's message")
        XCTAssertTrue(reason.contains("return APIClient.failureReason(error)"))
        for file in [settings, run, plan, screens, model] {
            XCTAssertFalse(file.contains("WikiCopy.refused"), "an action still has the generic refusal title")
        }
    }

    // MARK: the event, and the card

    /// `wiki.changed` re-reads the Wiki and nothing else: it has its own arm ahead of the default one
    /// that snapshots the sessions, and the reconnect re-reads the Wiki too.
    func testWikiChangedReReadsTheWikiNotTheSessions() throws {
        let app = code(try source("AppModel.swift"))
        let apply = try slice(app, from: "private func apply(_ ev: ControlEvent) {", to: "private func mergeSessionSummary")
        let arm = try slice(apply, from: "case .wiki:\n", to: "case .folders:")
        XCTAssertTrue(arm.contains("whenSeen(\"wiki\")") && arm.contains("$0.wiki?.nudge()"))
        XCTAssertFalse(arm.contains("scheduleControlRefresh"), "a wiki event is not a session event")
        XCTAssertTrue(apply.contains("switch ControlEventRoute.of(ev) {"), "its own route, never the Open list's")
        let connected = try slice(app, from: "private func alignOnScreenAfterConnect() async {", to: "\n    }\n")
        XCTAssertTrue(connected.contains("if selectedSection == .wiki {\n            if let wiki { Task { await wiki.reloadLoaded() } }"),
                      "a reconnect re-reads the Wiki while it is on screen")
        XCTAssertTrue(connected.contains("} else if let wiki, wiki.spacesState.hasLoaded {\n            Task { await wiki.loadSpaces() }"),
                      "and otherwise its spaces: the drawer's number is on screen beside every section")
        XCTAssertTrue(app.contains("let wikiModel = WikiModel(baseURL: url, tokenStore: tokenStore)"))
    }

    /// An `orbit-wiki:` card wears the Wiki's book, names the entry's kind beside the type, badges its
    /// trust and marks its anchor; the one door opens the entry's page.
    func testTheWikiLinkCard() throws {
        let view = code(try source("Views/OrbitLinkCardView.swift"))
        XCTAssertTrue(view.contains("case .wiki:    return AppSection.wiki.systemImage"))
        XCTAssertTrue(view.contains("Text(content.typeName)"))
        XCTAssertTrue(view.contains("WikiBadge(text: WikiCopy.trustLabel(trust, l10n: l10n), tone: WikiLogic.trustTone(trust))"))
        XCTAssertTrue(view.contains("if let mark = line.anchorMark {"))
        let cards = code(try source("OrbitLinkCards.swift"))
        XCTAssertTrue(cards.contains("case .wikiEntry(let id): openWikiEntry(id, overConsole: overConsole)"))
        XCTAssertTrue(cards.contains("wikiSpaceSlug: readings[ref.target.key]?.preview.wiki?.spaceSlug"),
                      "Copy link on a wiki card is the entry's page, which takes its space")
        let app = code(try source("AppModel.swift"))
        let open = try slice(app, from: "func openWikiEntry(_ id: String, overConsole: Bool = false) {", to: "\n    }")
        assertOrder(open, ["if overConsole {", "push(.wikiEntry(entryID: id))", "selectedSection = .wiki",
                           "nav.path = [.wikiEntry(entryID: id)]"], "where a wiki link opens")
    }
}
