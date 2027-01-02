import Foundation
import XCTest
@testable import OrbitKit

/// The iOS project row and its sessions page (design §4–5). Source checks cover the SwiftUI
/// connections Linux cannot compile; navigation and grouping values have their own executable tests.
final class SessionProjectPageWiringTests: XCTestCase {
    private struct SourceMissing: Error { let path: String }

    private func appSource(_ relative: String) throws -> String {
        let path = "src/macos/OrbitApp/Sources/OrbitApp/\(relative)"
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(path)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: path)
    }

    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    private func slice(_ text: String, from start: String, to end: String,
                       file: StaticString = #filePath, line: UInt = #line) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`", file: file, line: line)
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`", file: file, line: line)
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    private func branches(of needle: String, in text: String,
                          file: StaticString = #filePath, line: UInt = #line) throws -> [String] {
        let at = try XCTUnwrap(text.range(of: needle), "no `\(needle)`", file: file, line: line)
        var stack: [String] = []
        for row in text[..<at.lowerBound].split(separator: "\n", omittingEmptySubsequences: false) {
            let directive = row.components(separatedBy: "//")[0].trimmingCharacters(in: .whitespaces)
            if directive.hasPrefix("#if ") {
                stack.append(String(directive.dropFirst(4)))
            } else if directive.hasPrefix("#elseif "), !stack.isEmpty {
                stack[stack.count - 1] = String(directive.dropFirst(8))
            } else if directive == "#else", let open = stack.popLast() {
                stack.append("!" + open)
            } else if directive == "#endif" {
                _ = stack.popLast()
            }
        }
        return stack
    }

    func testTheWorkspaceAndFolderListsDrawTheGroupingResult() throws {
        let agents = code(try appSource("Views/AgentsView.swift"))
        let listing = try slice(agents, from: "private static func projectListing(_ inputs: SessionListInputs, _ lines: SessionLineCache) -> SessionProjectListing {", to: "\n    }")
        for part in ["if let paged = inputs.pagedListing(",
                     "SessionProjectGrouping.listing(shownSessions,",
                     "let shownSessions = inputs.shownSessions",
                     "projects: inputs.projects, view: inputs.view,",
                     "byTag: inputs.byTag, searching: inputs.searching,",
                     "runnerOffline: inputs.runnerOffline,",
                     "let coordinators = inputs.allSessions.filter(isCoordinator) + inputs.accountSessions.filter(isCoordinator)",
                     // The line the project row is composed from reads the account's recaps switch
                     // (the grouping's inputs carry it, so a toggle regroups).
                     "line: { lines.line(for: $0, watching: inputs.watch(for: $0.id),",
                     "recaps: inputs.recaps, l10n: l10n) }",
                     "let l10n = OrbitL10n(inputs.language)",
                     "coordinators: coordinators,",
                     "contentSessions: inputs.view == .open ? inputs.accountSessions : inputs.allSessions",
                     // A project is a row only where its coordinator runs (owner 2026-11-07, option A).
                     "workspaceID: inputs.workspaceID,"] {
            XCTAssertTrue(listing.contains(part), "the workspace grouping carries `\(part)`")
        }
        let inputs = try slice(agents, from: "private var listInputs: SessionListInputs {", to: "\n    }")
        for part in ["accountSessions: app.openProjectSessions, allSessions: agents.allProjectSessions,",
                     "projects: app.projects?.sidebarProjects ?? [],",
                     "watches: app.watches?.summaries ?? [:],",
                     "searching: isSearching,", "language: l10n.language)"] {
            XCTAssertTrue(inputs.contains(part), "the workspace grouping's inputs carry `\(part)`")
        }
        let folders = try slice(agents, from: "private static func folderListing(_ projectListing: SessionProjectListing, _ inputs: SessionListInputs) -> SessionFolderListing {", to: "\n    }")
        XCTAssertTrue(folders.contains("SessionFolderGrouping.listing(inputs.shownSessions,"))
        XCTAssertTrue(folders.contains("folders: projectListing.folders"))
        XCTAssertTrue(folders.contains("projectListing.entries.map(\\.timeGroupingSession)"))
        XCTAssertTrue(agents.contains("let projectRows = Dictionary(uniqueKeysWithValues: projectListing.projects.map { ($0.id, $0) })"))
        XCTAssertTrue(agents.contains("let projectMarks = grouping.projectListing.marks"))
        XCTAssertTrue(agents.contains("listRow(session, projects: projectRows, marks: projectMarks)"))
        XCTAssertFalse(agents.contains("listRow(session, projects: projectRows)"), "every row is handed the marks")
        let row = try slice(agents, from: "@ViewBuilder private func listRow(_ s: Session, projects: [String: SessionProjectRow],", to: "\n    }")
        XCTAssertTrue(row.contains("SessionListEntryRow("), "the list's one entry builder draws the row")
        // The entry builder is the one place the project/session split lives, so both lists share it.
        let entry = try slice(code(try appSource("Views/SessionListRow.swift")),
                              from: "struct SessionListEntryRow: View {", to: "\n}\n")
        XCTAssertTrue(entry.contains("if let project {"))
        // Each row holds only its own project row and mark: SwiftUI compares a row's inputs on every
        // list update, and the whole dictionaries made that rows × projects × members (a watchdog kill).
        XCTAssertTrue(entry.contains("let project: SessionProjectRow?"))
        XCTAssertFalse(entry.contains("[String: SessionProjectRow]") || entry.contains("[String: SessionProjectMark]"))
        XCTAssertTrue(entry.contains("SessionProjectListRow(row: project"),
                      "the recency projection is rendered as a project, never as a session")
        XCTAssertTrue(entry.contains("SessionRow("))
        XCTAssertEqual(try branches(of: "private static func projectListing(_ inputs: SessionListInputs, _ lines: SessionLineCache) -> SessionProjectListing {", in: agents), [],
                       "the Mac's list groups as the iPad's and web's do")

        let page = code(try appSource("Views/SessionFolderPage.swift"))
        let folderListing = try slice(page, from: "private static func projectListing(_ inputs: SessionListInputs, _ lines: SessionLineCache) -> SessionProjectListing {", to: "\n    }")
        XCTAssertTrue(folderListing.contains("if let paged = inputs.pagedListing("), "the folder's own pages, when it has them")
        XCTAssertTrue(folderListing.contains("SessionProjectGrouping.listing(inputs.shownSessions,"))
        XCTAssertTrue(folderListing.contains("folderID: inputs.folderID"))
        XCTAssertTrue(folderListing.contains("searching: inputs.searching"))
        XCTAssertTrue(folderListing.contains("let l10n = OrbitL10n(inputs.language)"))
        XCTAssertTrue(folderListing.contains("workspaceID: inputs.workspaceID,"))
        let pageInputs = try slice(page, from: "private var listInputs: SessionListInputs {", to: "\n    }")
        for part in ["sessions: app.agents?.agentSessions ?? [],", "pages: app.agents?.pages(listScope(view)),",
                     "folderID: address.folderID,",
                     "searching: isSearching,", "watches: app.watches?.summaries ?? [:],", "language: l10n.language)"] {
            XCTAssertTrue(pageInputs.contains(part), "the folder page's grouping inputs carry `\(part)`")
        }
        XCTAssertTrue(page.contains("return projectListing.entries.map(\\.timeGroupingSession)"))
        XCTAssertTrue(page.contains("let projectRows = Dictionary(uniqueKeysWithValues: projectListing.projects.map { ($0.id, $0) })"))
        XCTAssertTrue(page.contains("let projectMarks = grouping.projectListing.marks"))
        XCTAssertTrue(page.contains("folderSection(index: index, section: section, projects: projectRows, marks: projectMarks)"),
                      "the list's one ForEach hands the section its rows and marks")
        XCTAssertTrue(page.contains("listRow(session, projects: projects, marks: marks)"),
                      "and the section hands every row the marks")
        XCTAssertFalse(page.contains("listRow(session, projects: projects)"), "every row is handed the marks")
        let folderRow = try slice(page, from: "@ViewBuilder private func listRow(_ s: Session, projects: [String: SessionProjectRow],", to: "\n    }")
        XCTAssertTrue(folderRow.contains("SessionListEntryRow("), "the same one entry builder")
    }

    /// Both lists regroup only when an input changed: the body reads the memo, and the grouping is
    /// static so it cannot read a fact the memo's key leaves out (`SessionListingMemo`).
    func testBothListsGroupThroughTheMemoFromTheirInputsAlone() throws {
        for relative in ["Views/AgentsView.swift", "Views/SessionFolderPage.swift"] {
            let source = code(try appSource(relative))
            XCTAssertTrue(source.contains("@State private var listingMemo = SessionListingMemo<SessionListGrouping>()"), relative)
            XCTAssertTrue(source.contains("let grouping = listingMemo.value(for: listInputs, showing: listShowing, compute: Self.grouping)"), relative)
            XCTAssertTrue(source.contains("let projectRows = grouping.projectRows"), relative)
            let grouping = try slice(source, from: "private static func grouping(_ inputs: SessionListInputs, _ lines: SessionLineCache) -> SessionListGrouping {",
                                     to: "\n    }")
            XCTAssertTrue(grouping.contains("Self.projectListing(inputs, lines)"), relative)
            XCTAssertFalse(source.contains("private var projectListing"), "\(relative) regroups outside the memo")
            for name in ["projectListing", "timeSections"] {
                let function = try slice(source, from: "private static func \(name)(", to: "\n    }")
                XCTAssertFalse(function.contains("app."), "\(relative)'s \(name) reads a model the memo does not key on")
            }
        }
    }

    /// A phone's tap opens the coordinator's conversation (owner 2026-11-11, board 5); the iPad's
    /// column follows the desktop rule, opening the conversation beside the project's page, and the
    /// menu's Sessions still opens the page on both.
    func testTheRowOpensTheCoordinatorOnAPhoneAndItsMenuUsesTheGroupingTarget() throws {
        // One project row for both lists, inside the shared shell: the list only supplies its
        // Move callback.
        let source = code(try appSource("Views/SessionProjectPage.swift"))
        let row = try slice(source, from: "struct SessionProjectListRow: View {", to: "\n}\n")
        XCTAssertTrue(row.contains("SessionProjectAddress(projectID: row.projectId"))
        XCTAssertTrue(row.contains("private var onOpenTarget: () -> Void {"))
        XCTAssertTrue(row.contains("content: { SessionProjectRowView(row: row).equatable() }"))
        let tap = try slice(row, from: "private var onTap: () -> Void {", to: "private var onOpenTarget")
        XCTAssertTrue(tap.contains("switch SessionProjectSheet.rowTap(row, held: held)"),
                      "a phone's tap is OrbitKit's rule, read against the sessions the app holds")
        XCTAssertTrue(tap.contains("switch SessionProjectSheet.desktopRowTap(row, held: held)"),
                      "the iPad's column follows the Mac's and web desktop's rule")
        XCTAssertTrue(tap.contains("case .waiting(let session): app.openWaitingMember(session, project: address, push: false)"))
        XCTAssertTrue(tap.contains("app.openProjectMember(coordinator, push: false)"),
                      "the iPad's column opens the coordinator in the detail pane, not only the page")
        XCTAssertTrue(tap.contains("case .waitingMember(let member): app.openWaitingMember(member, project: "),
                      "a member waiting on you is opened at its card (owner 2026-11-14)")
        XCTAssertTrue(tap.contains("case .coordinator(let coordinator): app.openProjectMember(coordinator, push: true)"),
                      "the coordinator's conversation is pushed over the list")
        XCTAssertTrue(tap.contains("case .sessions: app.openProjectSessions("))
        XCTAssertFalse(tap.contains("row.target"), "which session the line names is OrbitKit's to read")
        let open = try slice(row, from: "private var onOpenTarget: () -> Void {", to: "private var onSessions")
        XCTAssertEqual(open.components(separatedBy: "switch row.target").count - 1, 1)
        XCTAssertTrue(open.contains("case .session(let id):"))
        XCTAssertTrue(open.contains("$0.id == id"))
        XCTAssertTrue(open.contains("app.openProjectMember(session, push: true)"))
        XCTAssertTrue(open.contains("app.openIPadProjectSessions(address, opening: session)"),
                      "the iPad opens the member beside the project's right-hand column")
        XCTAssertTrue(open.contains("case .project:"))
        XCTAssertTrue(open.contains("return onSessions"))
        let sessions = try slice(row, from: "private var onSessions: () -> Void {", to: "private var onProject")
        XCTAssertTrue(sessions.contains("app.openProjectSessions(address)"), "a phone pushes the page")
        XCTAssertTrue(sessions.contains("app.openIPadProjectSessions(address)"), "the iPad attaches the column")
        XCTAssertTrue(row.contains("Button(action: onSessions)"), "Sessions opens the project's page")
        XCTAssertTrue(row.contains("menu: { menu(pin: SessionRowAction.pin(coordinator, in: app)) })"),
                      "the menu knows which list it is in, for Complete, and pins the coordinator")
        XCTAssertTrue(row.contains("Button(action: onOpenTarget)"),
                      "the Open Session menu keeps the grouping target")
        XCTAssertTrue(row.contains("app.openProject(row.projectId)"))
        XCTAssertTrue(row.contains("onMove(coordinator)"))
        let agents = code(try appSource("Views/AgentsView.swift"))
        let workspaceMove = try slice(agents, from: ".sheet(item: $movingSession) { s in", to: "\n        }")
        XCTAssertTrue(workspaceMove.contains("agents.agent(s.agent?.id ?? s.agentId ?? agent.id)"))
        XCTAssertTrue(workspaceMove.contains("SessionMoveSheet(session: s, workspace: workspace, listed: agents.allSessions,"))
        let folder = code(try appSource("Views/SessionFolderPage.swift"))
        let folderMove = try slice(folder, from: ".sheet(item: $movingSession) { s in", to: "\n        }")
        XCTAssertTrue(folderMove.contains("app.agents?.agent(s.agent?.id ?? s.agentId ?? address.agentID)"))
        XCTAssertTrue(folderMove.contains("SessionMoveSheet(session: s, workspace: workspace, listed: app.agents?.allSessions ?? [],"))
        XCTAssertTrue(folderMove.contains(
            "folderCounts: app.agents?.pages(SessionListScope(agentID: workspace.id, view: view))?.folderCounts)"))
    }

    /// Owner 2026-11-14: the waiting member's conversation opens at the top of its card. The model
    /// points the console at the card before the frame goes up; the console spends that once the
    /// card is read; the transcript places the card's top under the bar, off the live tail. So does a
    /// row of the project's page that needs you, the coordinator's included. Every other way into a
    /// conversation keeps its bottom pin.
    func testTheWaitingMemberOpensAtTheTopOfItsCard() throws {
        let app = code(try appSource("AppModel.swift"))
        let open = try slice(app, from: "func openWaitingMember(_ session: Session, project: SessionProjectAddress, push: Bool) {",
                             to: "\n    }")
        XCTAssertTrue(open.contains("focusWaitingCard(in: session)"))
        XCTAssertTrue(open.contains("if !push { openProjectSessions(project) }"),
                      "a column shell shows the project's page beside the member")
        XCTAssertTrue(open.contains("openProjectMember(session, push: push)"))
        XCTAssertEqual(app.components(separatedBy: ".focusWaitingCard()").count - 1, 1,
                       "one door, for the project row's waiting tap and the project page's rows that need you")
        let member = try slice(code(try appSource("Views/SessionProjectPage.swift")),
                               from: "private func openMember(_ session: Session) {", to: "\n    }")
        XCTAssertTrue(member.contains("if (session.pendingApprovals ?? 0) > 0 || session.waitingKind != nil { app.focusWaitingCard(in: session) }"),
                      "a member that is not waiting on you keeps its bottom pin")

        let console = code(try appSource("ConsoleModel.swift"))
        let follow = try slice(console, from: "private func followPendingWaitingCard() {", to: "\n    }")
        XCTAssertTrue(follow.contains("let rows = TranscriptRows.build(state: state, statusCards: localStatusCards,"),
                      "the rows the transcript draws, so the request waits until the card is one of them")
        XCTAssertTrue(follow.contains("decisionCards: placedDecisionCards + permissionModeCards,"))
        XCTAssertTrue(follow.contains("conversationCreatedAt: conversationCreatedAt)"),
                      "the same conversation boundary as the transcript, so earlier records stay hidden")
        XCTAssertTrue(follow.contains("SessionProjectSheet.waitingCardRowID(rows: rows, openCards: openBelowRows + waitingLandingRows)"))
        XCTAssertTrue(follow.contains("cardRequest = ScrollRequest(rowID: rowID, tick: scrollTick)"))
        let publish = try slice(console, from: "private func publishStateNow(deltaOnly: Bool = false) {", to: "\n    }")
        XCTAssertTrue(publish.contains("followPendingWaitingCard()"), "an approval read lands on its card")
        let ruler = try slice(console, from: "func refreshRulerQuestions(force: Bool = false) async {",
                              to: "lastRulerRead = Date()\n    }")
        XCTAssertTrue(ruler.contains("followPendingWaitingCard()"), "a delivered card's read lands on it")
        let deliver = try slice(console, from: "private func deliver(_ kind: DeliveredDecisionCard.Kind,\n                         placement: DeliveredDecisionCard.Placement) {", to: "\n    }")
        XCTAssertTrue(deliver.contains("followPendingWaitingCard()"), "a card delivered by any read lands on it")
        let requests = try slice(console, from: "func adoptOwnerRequests(_ requests: [OwnerRequest]) {", to: "\n    }")
        XCTAssertTrue(requests.contains("followPendingWaitingCard()"),
                      "an owner request — the board's card — arrives from the account's list, not from a publish")

        let view = code(try appSource("Views/Console/ConsoleView.swift"))
        // The transcript's rows are built in `builtRows`; `rows` folds settled cards on top of them.
        let rows = try slice(view, from: "private var builtRows: [TranscriptRow] {", to: "\n    }")
        XCTAssertTrue(rows.contains("decisionCards: console.placedDecisionCards + console.permissionModeCards,"))
        XCTAssertTrue(rows.contains("conversationCreatedAt: conversationCreatedAt,"))
        XCTAssertTrue(view.contains("console.conversationCreatedAt ?? app.session(id: console.sessionID)?.createdAt"))
        let card = try slice(view, from: ".onChange(of: console.cardRequest, initial: true) { _, request in",
                             to: "\n        }")
        XCTAssertTrue(card.contains("console.cardRequestFollowed()"))
        XCTAssertTrue(card.contains("atBottom = false"), "off the live tail, so the next publish does not pull it down")
        XCTAssertTrue(card.contains("holdScroll(to: request.rowID, anchor: .top, animated: false)"),
                      "the card's top — header and title — not its middle or the transcript's end")
        XCTAssertFalse(card.contains("opensReview"), "the card is answered in place, no review sheet")
        XCTAssertTrue(card.contains("landing = TranscriptLanding(rowID: request.rowID, sessionID: sessionID, place: .top, at: Date())"),
                      "held while the rows above are measured: a self-sizing List lands by estimates first")
        let publishFollow = try slice(view, from: ".onChange(of: console.stateRevision) {", to: "recomputeStuck()")
        XCTAssertTrue(publishFollow.contains("if keepLanding(proxy) {"),
                      "a publish while the card is held keeps the card's top rather than following the tail")
        XCTAssertTrue(view.contains("atBottom = true; landing = nil; console.readerTookOver()"),
                      "the reader's own send lets go of the card, and of a request not yet followed")
        // The reader's own scroll lets go too: the put-backs and the publish branch stop once a finger
        // (or, on macOS, the trackpad or wheel) has moved the list.
        let trackers = try slice(view, from: "private func tracker(ruler:", to: "private func repinAfterResize")
        XCTAssertEqual(trackers.components(separatedBy: "readerScrolled: { landing = nil; console.readerTookOver() }").count - 1, 2,
                       "both platforms' trackers clear the hold, and a request not yet followed, on the reader's scroll")
        let tookOver = try slice(console, from: "func readerTookOver() {", to: "\n    }")
        XCTAssertTrue(tookOver.contains("pendingWaitingCardAt = nil"))
        XCTAssertTrue(tookOver.contains("cardRequest = nil"))
        let scrollTracker = try slice(view, from: "private struct ScrollTracker", to: "private struct AnchorRow: ViewModifier {")
        XCTAssertTrue(scrollTracker.contains("if phase == .interacting { readerScrolled() }"),
                      "the reader's interaction, never the app's own scrollTo (.animating or none)")
        XCTAssertEqual(try branches(of: "if phase == .interacting { readerScrolled() }", in: scrollTracker), [],
                       "on both platforms, not inside the iOS-only block")
        XCTAssertTrue(view.contains(".onAppear { proxy.scrollTo(bottomID, anchor: .bottom); recomputeStuck() }"),
                      "every other opening keeps the bottom pin")
    }

    func testTheTwoShellsOpenTheProjectSessionsPageTheirOwnWay() throws {
        let compact = code(try appSource("Views/CompactShell.swift"))
        let frames = try slice(compact, from: "case .compose(let agentID, let folderID):", to: "default:")
        XCTAssertTrue(frames.contains("case .sessionProject(let address, asDestination: false):"))
        XCTAssertTrue(frames.contains("case .sessionProject(let address, asDestination: true):"))
        XCTAssertTrue(frames.contains("SessionProjectPage(address: address)"))

        let agents = code(try appSource("Views/AgentsView.swift"))
        XCTAssertFalse(agents.contains("SessionProjectPage(address: address, rowNavigation: rowNavigation)"),
                       "the iPad's session column keeps the list; the project sits in the right-hand column")

        let app = code(try appSource("AppModel.swift"))
        let open = try slice(app, from: "func openProjectSessions(_ address: SessionProjectAddress) {", to: "\n    }")
        XCTAssertTrue(open.contains("nav.enterProjectSessions(address)"))
        let leave = try slice(app, from: "func leaveProjectSessions(_ projectID: String? = nil) {", to: "\n    }")
        XCTAssertTrue(leave.contains("nav.leaveProjectSessions(projectID)"))
    }

    func testTheProjectPageHasNoSearchAndOtherListsKeepTheColumnsSearch() throws {
        let page = code(try appSource("Views/SessionProjectPage.swift"))
        for forbidden in ["searchQuery", "searchResults", "runSearch", "searchSessions", "sessionListSearch"] {
            XCTAssertFalse(page.contains(forbidden), "the project page does not connect `\(forbidden)`")
        }
        let agents = code(try appSource("Views/AgentsView.swift"))
        XCTAssertTrue(agents.contains(".sessionListSearch(text: $searchQuery,"))
        XCTAssertTrue(agents.contains("SessionFolderPage(address: address, rowNavigation: rowNavigation, searchQuery: $searchQuery)"))
        XCTAssertTrue(agents.contains("searchQuery: $searchQuery, rowNavigation: rowNavigation)"))
        let search = code(try appSource("Views/SessionListSearch.swift"))
        XCTAssertFalse(search.contains("isEnabled"), "no list turns its search field off any more")
        XCTAssertTrue(search.contains("modifier(DrawerSearch(text: text))") && search.contains("content.searchable(text: $text"))
    }

    func testTheRowsUseTheCompactAndRegularSessionLayouts() throws {
        let source = code(try appSource("Views/SessionProjectPage.swift"))
        let row = try slice(source, from: "struct SessionProjectRowView: View {", to: "\n}\n")
        XCTAssertTrue(row.contains("SessionListPresentation.resolve(isCompactWidth: horizontalSizeClass == .compact) == .regular"))
        XCTAssertTrue(row.contains("regularIOSRow"))
        XCTAssertTrue(row.contains("compactRow"))
        let compact = try slice(row, from: "private var compactRow: some View {", to: "\n    }")
        XCTAssertTrue(compact.contains("spacing: OrbitTextScale.points(3)"))
        XCTAssertTrue(compact.contains(".padding(.vertical, OrbitTextScale.points(2))"), "the compact row uses the 75pt session layout scaled with text")
        let regular = try slice(row, from: "private var regularIOSRow: some View {", to: "\n    }")
        XCTAssertTrue(regular.contains("spacing: OrbitTextScale.points(4)"))
        XCTAssertTrue(regular.contains(".padding(.vertical, OrbitTextScale.points(5))"))
        XCTAssertFalse(row.contains("square.grid.2x2"))
        XCTAssertTrue(row.contains("Text(row.title)"))
        let firstLine = try slice(row, from: "private var firstLine: some View {", to: "\n    }")
        XCTAssertTrue(firstLine.contains(".lineLimit(1)"))
        XCTAssertTrue(firstLine.contains(".fixedSize()"))
        XCTAssertFalse(firstLine.contains(".fixedSize(horizontal: regular, vertical: false)"))
        XCTAssertFalse(row.contains(".bold()") || row.contains(".semibold"), "项目条目标题与会话行同一字重（owner 10-04）")
        XCTAssertTrue(row.contains("row.line.text"))
        XCTAssertFalse(row.contains("SessionCoordinatorBadge"))
        XCTAssertFalse(row.contains("NeedsYouCountCapsule"), "attention is a dot, never a count")
        XCTAssertTrue(row.contains("SpinnerGlyph(color: .secondary)"))
        XCTAssertFalse(row.contains("BreathingGlyph"), "a background job spins the row, no separate breathing mark")
        XCTAssertTrue(row.contains("Color.orange"))
        XCTAssertTrue(row.contains("row.listedAt"), "time follows the group's newest listing, where the row sits")
        // The down coordinator's icon: before the spinner or amber dot on iOS, before the time on both.
        let mac = try slice(row, from: "private var macRow: some View {", to: "\n    }")
        for (line, marks) in [(firstLine, "coordinatorIcons"), (mac, "coordinatorMarks")] {
            let mark = try XCTUnwrap(line.range(of: marks))
            let time = try XCTUnwrap(line.range(of: "Text(relative)"))
            XCTAssertLessThan(mark.lowerBound, time.lowerBound)
        }
        XCTAssertLessThan(try XCTUnwrap(firstLine.range(of: "coordinatorIcons")).lowerBound,
                          try XCTUnwrap(firstLine.range(of: "liveIndicator")).lowerBound)
        XCTAssertTrue(row.contains("SessionRowIconsView(icons: row.coordinatorIcons)"))
        XCTAssertTrue(row.contains("case .failed: return .red"))
    }

    /// One tap target: the shell is the button, and the content carries no press of its own — the
    /// progress chip is inline, not a second way in.
    func testTheWholeRowIsOneButtonWithTheProgressChipInline() throws {
        let source = code(try appSource("Views/SessionProjectPage.swift"))
        let row = try slice(source, from: "struct SessionProjectRowView: View {", to: "\n}\n")
        XCTAssertFalse(row.contains("Button("), "the content draws no press of its own")
        XCTAssertFalse(row.contains("onSessions"), "the row has one tap target")
        XCTAssertFalse(row.contains("progressTap"))
        XCTAssertFalse(row.contains("progressChip.hidden()"))
        // The shell is that one press, with a project's own open target in either shape.
        let shell = code(try appSource("Views/SessionListRow.swift"))
        XCTAssertTrue(shell.contains("Button(action: onOpen)"), "the opens-it-itself shape")
        XCTAssertTrue(shell.contains("if let onOpen { onOpen() } else { app.openSessionRow(subject) }"),
                      "and the compact shape")
    }

    func testThePageHeaderShowsTheProjectNameCountAndOneProjectAction() throws {
        let source = code(try appSource("Views/SessionProjectPage.swift"))
        let page = try slice(source, from: "struct SessionProjectPage: View {", to: "\n}\n")
        let title = try slice(page, from: "private var title: some View {", to: "\n    }")
        XCTAssertTrue(title.contains("Text(titleText)"))
        // The count is the project sessions button's own (`AppModel.projectSessionCount`): none
        // until the page's read has answered, so neither number changes when the sheet opens.
        XCTAssertTrue(title.contains("app.projectSessionCount(address.projectID).map { SessionProjectCopy.pageSubtitle(sessions: $0, l10n: l10n) }"))
        XCTAssertFalse(title.contains("sessions.count"), "no count of its own beside the button's")
        XCTAssertTrue(page.contains("private var loading: Bool { app.projectSessionsLoading || app.projectSessionsAddress != address }"),
                      "nothing is known for the page before its own load has begun")
        XCTAssertTrue(title.contains("SessionProjectCopy.Words(l10n).pageSubtitleLoading"))
        XCTAssertTrue(title.contains(".foregroundStyle(.secondary)"))
        XCTAssertTrue(page.contains("ToolbarItem(placement: .principal) { title }"))
        XCTAssertFalse(page.contains("chevron.backward"), "the right-hand column has no Back; the header's button folds it")
        let open = try slice(page, from: "private var openProjectButton: some View {", to: "\n    }")
        XCTAssertTrue(open.contains("Button { openProject() }"))
        XCTAssertTrue(open.contains("SessionProjectCopy.Words(l10n).openProject"))
        XCTAssertTrue(page.contains("ToolbarItem(placement: openPlacement) { openProjectButton }"))
        let trailing = try slice(page, from: "private var openPlacement: ToolbarItemPlacement {", to: "\n    }")
        XCTAssertTrue(trailing.contains(".topBarTrailing") && trailing.contains(".primaryAction"))
        XCTAssertFalse(page.contains("SessionProjectCopy.Words(l10n).openCoordinator"),
                       "the page has one way into the project (owner 10-06); the coordinator is the section above")
        XCTAssertFalse(page.contains("availableCoordinator"))
        XCTAssertFalse(open.contains("New session"))
        XCTAssertFalse(page.contains("startComposingSession"))
    }

    func testTheProjectRowHasExactlyTheAllowedMenuAndSwipeActions() throws {
        let source = code(try appSource("Views/SessionProjectPage.swift"))
        let row = try slice(source, from: "struct SessionProjectListRow: View {", to: "\n}\n")
        let full = try slice(row, from: "private func menu(pin: RowSwipeAction?) -> some View {", to: "\n    }")
        // A finished project's row leads with Complete and a divider (§4.3, owner 2026-11-07); the rest
        // of the menu is every project row's.
        let complete = try slice(full, from: "if row.offersComplete(in: view) {", to: "\n        }")
        let completeOrder = try [
            XCTUnwrap(complete.range(of: "app.completeProjectSessions(row)")?.lowerBound),
            XCTUnwrap(complete.range(of: "SessionProjectCopy.Words(l10n).complete")?.lowerBound),
            XCTUnwrap(complete.range(of: "Divider()")?.lowerBound),
        ]
        XCTAssertEqual(completeOrder, completeOrder.sorted())
        XCTAssertLessThan(try XCTUnwrap(full.range(of: complete)?.lowerBound),
                          try XCTUnwrap(full.range(of: "SessionProjectCopy.Words(l10n).openSession")?.lowerBound),
                          "Complete is the menu's first item")
        let menu = full.replacingOccurrences(of: complete, with: "")
        let order = try [
            XCTUnwrap(menu.range(of: "SessionProjectCopy.Words(l10n).openSession")?.lowerBound),
            XCTUnwrap(menu.range(of: "SessionProjectCopy.Words(l10n).sessions")?.lowerBound),
            XCTUnwrap(menu.range(of: "SessionProjectCopy.Words(l10n).openProject")?.lowerBound),
            XCTUnwrap(menu.range(of: "Divider()")?.lowerBound),
            XCTUnwrap(menu.range(of: "pin.menuItem")?.lowerBound),
            XCTUnwrap(menu.range(of: "SessionProjectCopy.Words(l10n).move")?.lowerBound),
        ]
        XCTAssertEqual(order, order.sorted())
        XCTAssertEqual(menu.components(separatedBy: "Button(action:").count - 1, 4)
        XCTAssertFalse(menu.contains("SessionProjectCopy.Words(l10n).openCoordinator"))
        XCTAssertTrue(menu.contains("Button(action: onOpenTarget)"))
        XCTAssertTrue(menu.contains(".disabled(!canOpenSession)"))
        let canOpen = try slice(row, from: "private var canOpenSession: Bool {", to: "\n    }")
        XCTAssertTrue(canOpen.contains("if case .session = row.target { return true }"))
        XCTAssertTrue(canOpen.contains("return false"), "a project-page fallback is not an openable session")
        let outsideComplete = row.replacingOccurrences(of: complete, with: "")
        for forbidden in ["Complete", "Share", "Delete", "Approve", "Answer", "Respond"] {
            XCTAssertFalse(outsideComplete.contains(forbidden), "project entries cannot offer `\(forbidden)`")
        }
        // Pin and Move act on the coordinator, and both are the one implementations a plain session's
        // row draws. The shell owns the surfaces they appear on.
        XCTAssertTrue(row.contains("leading: row.leadingActions(in: view, mayWork: app.accounts.mayWork, mayDecide: mayDecide).map { swipeAction($0, coordinator) }"))
        XCTAssertTrue(row.contains("trailing: row.trailingActions().map { swipeAction($0, coordinator) }"))
        XCTAssertTrue(row.contains("case .pin: return SessionRowAction.pin(coordinator, in: app)"))
        XCTAssertTrue(row.contains("case .move: return SessionRowAction.move(l10n: l10n) { onMove(coordinator) }"))
        XCTAssertTrue(row.contains("leadingFullSwipe: SessionProjectRow.allowsFullSwipe"),
                      "a full swipe fires nothing on a project row, in every state")
        XCTAssertEqual(row.components(separatedBy: "RowSwipeAction(title:").count - 1, 3,
                       "only Pause, Resume and Complete are built here; Pin and Move are the shared ones")
        let shell = code(try appSource("Views/SessionListRow.swift"))
        XCTAssertTrue(shell.contains(".swipeActions(edge: .leading"))
        XCTAssertTrue(shell.contains(".swipeActions(edge: .trailing"))
        let builder = try slice(code(try appSource("Views/SessionRowActions.swift")),
                                from: "enum SessionRowAction {", to: "\n}")
        XCTAssertTrue(builder.contains("title: model.l10n.t(pinned ? OrbitL10n.Sessions.listUnpin : OrbitL10n.Sessions.listPin)"))
        XCTAssertTrue(builder.contains("model.setPinned(session, pinned: !pinned)"))
    }

    /// Complete on a finished project's row asks the server to move the whole project (§3.6), never
    /// the coordinator alone, and reads the lists again so the row leaves Open.
    func testCompleteOnAProjectRowCallsTheServersProjectDoor() throws {
        let model = code(try appSource("AppModel.swift"))
        let complete = try slice(model, from: "func completeProjectSessions(_ row: SessionProjectRow) {", to: "\n    }\n")
        XCTAssertTrue(complete.contains("api.completeProjectSessions(row.projectId)"))
        XCTAssertFalse(complete.contains("api.completeSession("))
        XCTAssertTrue(complete.contains("leaveIfOpen(id)"))
        XCTAssertTrue(complete.contains("await reloadSessionLists()"))
    }

    func testTheProjectSessionsLoadAvoidsAsyncLets() throws {
        let app = code(try appSource("AppModel.swift"))
        let load = try slice(app, from: "func loadProjectSessions(_ address: SessionProjectAddress) async {", to: "\n    }")
        XCTAssertFalse(load.contains("async let"), "project session reads must avoid async-let teardown")
        XCTAssertTrue(load.contains("let openRead = Task {"))
        XCTAssertTrue(load.contains("try await api.listSessions(view: .open, projectId: address.projectID)"))
        XCTAssertTrue(load.contains("let completedRead = Task {"))
        XCTAssertTrue(load.contains("try await api.listSessions(view: .completed, projectId: address.projectID,\n"
                                    + "                                       limit: SessionListPage.projectCap)"))
        XCTAssertTrue(load.contains("defer {\n                openRead.cancel()\n                completedRead.cancel()\n            }"))
        XCTAssertTrue(load.contains("let rows = try await openRead.value + completedRead.value"))
    }

    func testThePageLoadsOpenAndCompletedAcrossAllWorkspacesAndDeduplicates() throws {
        let app = code(try appSource("AppModel.swift"))
        let load = try slice(app, from: "func loadProjectSessions(_ address: SessionProjectAddress) async {", to: "\n    }")
        XCTAssertTrue(load.contains("api.listSessions(view: .open, projectId: address.projectID)"))
        XCTAssertTrue(load.contains("api.listSessions(view: .completed, projectId: address.projectID,"))
        XCTAssertTrue(load.contains("let rows = try await openRead.value + completedRead.value"))
        XCTAssertTrue(load.contains("let kept = SessionFilter.removing(trashingSessions, from: rows)"))
        XCTAssertTrue(load.contains("let members = SessionProjectMembers.members(of: address.projectID, in: kept)")
                      && load.contains(".filter { !$0.isLanding }")
                      && load.contains("projectSessions = members"),
                      "one rule — this project's, never Trash, each once, newest first — without LANDING rows")
        XCTAssertFalse(load.contains("view: address.view"))
        XCTAssertFalse(load.contains("view: .trash"))
        XCTAssertFalse(load.contains("agentID:"))
        XCTAssertFalse(load.contains("agentId:"))
        XCTAssertFalse(load.contains("runnerId:"))
        XCTAssertTrue(load.contains("projectSessionsAddress == address, !Task.isCancelled"), "an old request cannot replace another project's rows")
        XCTAssertTrue(load.contains("sessionDetails.store(row)"))
        let open = try slice(app, from: "func openProjectMember(_ session: Session, push: Bool) {", to: "\n    }")
        XCTAssertTrue(open.contains("sessionDetails.store(session)"))
        let pushed = try slice(open, from: "if push {", to: "} else {")
        XCTAssertTrue(pushed.contains("self.push(node)"))
        XCTAssertFalse(pushed.contains("selectedAgentID"),
                       "a phone leaves the Workspace beneath alone, so back lands on the one the project's page "
                       + "was entered from (owner, 2026-10-06)")
        let selected = try slice(open, from: "} else {", to: "nav.selectConsole(node)")
        XCTAssertTrue(selected.contains("selectedAgentID = agentID"),
                      "the iPad's column follows a cross-workspace member into its workspace")
    }

    /// docs/mocks/project-column-member-switch (owner 2026-12-14): a click in the Mac's right-hand
    /// project column switches only the conversation — the sidebar and session list keep their
    /// workspace, even for a member filed in another one, as on web desktop.
    func testTheMacColumnSwitchesOnlyTheConversation() throws {
        let app = code(try appSource("AppModel.swift"))
        let select = try slice(app, from: "func selectProjectColumnMember(_ session: Session) {", to: "\n    }")
        XCTAssertTrue(select.contains("sessionDetails.store(session)"), "the console reads the member's workspace from its record")
        XCTAssertTrue(select.contains("nav.selectConsole("))
        XCTAssertFalse(select.contains("selectedAgentID"), "the list stays on the workspace it shows")
        XCTAssertFalse(select.contains("ProjectSessions"), "the column stays as it is")

        let source = code(try appSource("Views/SessionProjectPage.swift"))
        let page = try slice(source, from: "struct SessionProjectPage: View {", to: "\n}\n")
        let selection = try slice(page, from: "private var selection: Binding<String?>? {", to: "\n    }")
        XCTAssertTrue(selection.contains("selectMember(session)"))
        XCTAssertFalse(selection.contains("openProjectMember"))
        let member = try slice(page, from: "private func selectMember(_ session: Session) {", to: "\n    }")
        XCTAssertTrue(member.contains("app.selectProjectColumnMember(session)"))
        XCTAssertFalse(member.contains("#if"), "the Mac's column and the iPad's alike")
        let open = try slice(page, from: "private func openMember(_ session: Session) {", to: "\n    }")
        XCTAssertTrue(open.contains("if rowNavigation == .selection {") && open.contains("selectMember(session)"),
                      "the landing card's Open coordinator in the column switches only the conversation too")
    }

    /// The iPad matches web desktop: a list row keeps the session list, opens the conversation, and
    /// puts the project's sessions in a column at its right edge, which the header's button folds.
    func testTheIPadDrawsTheProjectColumnBesideTheConversation() throws {
        let agents = code(try appSource("Views/AgentsView.swift"))
        let detail = try slice(agents, from: "struct AgentConsoleDetail: View {", to: "private var detailContent: some View {")
        XCTAssertTrue(detail.contains("app.iPadProjectColumnAddress"))
        XCTAssertEqual(detail.components(separatedBy: "onClose: { app.setIPadProjectColumnFolded(true) })").count - 1, 2,
                       "docked beside the conversation or floating over it, with ✕ (owner 2026-12-28)")
        XCTAssertEqual(detail.components(separatedBy: "IPadSidebarDivider(stored: $").count - 1, 2,
                       "the docked column and the docked task are each dragged to a width of their own")
        XCTAssertFalse(detail.contains("systemGroupedBackground"),
                       "the project's column and a docked task are white to the top, as the conversation is")
        XCTAssertTrue(detail.contains("app.updateIPadProjectColumnLayout(detailWidth: width)"))
        XCTAssertTrue(detail.contains("IPadRightSidebarSwipe(open: openRightSidebarAction)"),
                      "a swipe left from the right edge opens it too")

        let app = code(try appSource("AppModel.swift"))
        let shown = try slice(app, from: "private var iPadProjectColumnProject: SessionProjectAddress? {", to: "\n    }")
        XCTAssertFalse(shown.contains("projectSessionsColumnDestination"),
                       "the drawer's project sits in the right-hand column too")
        let sync = try slice(app, from: "private func syncProjectColumn(for sessionID: String) {", to: "\n    }")
        XCTAssertTrue(sync.contains("SessionProjectSheet.columnFollowingSelection("), "the column follows the selection on both")

        let console = code(try appSource("Views/Console/ConsoleView.swift"))
        let header = try slice(console, from: "private var iPadHeader: some View {", to: "private func iPadTaskBadge(")
        XCTAssertTrue(header.contains("iPadProjectSessionsButton(projectID, session: session)"))
        XCTAssertTrue(header.contains("appModel.toggleIPadProjectColumn(projectID: projectID, session: session)"))
        XCTAssertTrue(header.contains(".foregroundStyle(shown ? Color.accentColor : Color.secondary)"),
                      "grey at rest and the accent while shown, as the Mac's button")
        XCTAssertTrue(header.contains("shown ? Color.accentColor.opacity(0.16) : Color.clear"), "on its tint while shown")

        let page = code(try appSource("Views/SessionProjectPage.swift"))
        let projectRow = try slice(page, from: "struct SessionProjectListRow: View {", to: "\n}\n")
        XCTAssertTrue(projectRow.contains("lit: lit"),
                      "the project row lights while its coordinator or a member is open")
        let shell = code(try appSource("Views/SessionListRow.swift"))
        XCTAssertTrue(shell.contains(".listRowBackground(selected ? SessionRowSelectionFill() : nil)"),
                      "both of the iPad's lists light the open row with the same soft fill")
        XCTAssertTrue(shell.contains("navigation == .selection && (lit || app.isHighlightedRow("), "never on a phone")
        let showing = try slice(app, from: "func isIPadProjectColumnShowing(_ projectID: String) -> Bool {", to: "\n    }")
        XCTAssertTrue(showing.contains("guard taskOverPageID == nil else { return false }"),
                      "the button is not lit while a task holds the right-hand slot")
        let taskSync = try slice(app, from: "func syncTaskRunSidebar(sessionID: String?, roomy: Bool, sessionChanged: Bool) {", to: "\n    }")
        XCTAssertTrue(taskSync.contains("if iPadProjectColumnAddress != nil { closed = true }"),
                      "a task's run does not dock its task over the iPad's project column, as on the Mac")
        let open = try slice(projectRow, from: "private var holdsOpenConversation: Bool {", to: "\n    }")
        XCTAssertTrue(open.contains("projectMembership?.projectId"), "any member, not only the coordinator")
        XCTAssertTrue(page.contains("private var rightColumn: Bool { rowNavigation == .selection }"),
                      "the iPad's column-shell page is always the right-hand column")
    }

    func testATaskRunOpenedBesideTheMacColumnKeepsTheColumn() throws {
        let app = code(try appSource("AppModel.swift"))
        let sync = try slice(app, from: "func syncTaskRunSidebar(sessionID: String?, roomy: Bool, sessionChanged: Bool) {", to: "\n    }")
        let mac = try slice(sync, from: "#if os(macOS)", to: "#endif")
        XCTAssertTrue(mac.contains("if macProjectColumnAddress != nil { closed = true }"),
                      "a task's run does not dock its task over an open project column")
        XCTAssertLessThan(try XCTUnwrap(sync.range(of: "closed = true")).lowerBound,
                          try XCTUnwrap(sync.range(of: "TaskRunSidebarLogic.autoOpenTaskID(")).lowerBound)
    }

    func testThePageDrawsProgressCoordinatorThenOrdinaryMemberRows() throws {
        let source = code(try appSource("Views/SessionProjectPage.swift"))
        let page = try slice(source, from: "struct SessionProjectPage: View {", to: "\n}\n")
        let order = try [
            XCTUnwrap(page.range(of: "            firstCard")?.lowerBound),
            XCTUnwrap(page.range(of: "Section(SessionProjectCopy.Words(l10n).coordinatorSection)")?.lowerBound),
            XCTUnwrap(page.range(of: "ForEach(timeSections)")?.lowerBound),
        ]
        XCTAssertEqual(order, order.sorted())
        XCTAssertTrue(page.contains("$0.projectMembership?.role != .coordinator"))
        let sections = try slice(page, from: "private var timeSections: [ProjectTimelineSection] {", to: "\n    }")
        XCTAssertTrue(sections.contains("ProjectTimeline.sections(sessions: sessions.filter"),
                      "the page's recency sections are the session grouping's")
        XCTAssertFalse(sections.contains("merges:"),
                       "the merges into main are rows of the Landings window, not the timeline (owner 2026-10-27)")
        XCTAssertTrue(page.contains(".task(id: address)"))
        XCTAssertTrue(page.contains("await app.loadProjectSessions(address)"))
        let progress = try slice(page, from: "private var progressLine: some View {", to: "\n    }")
        XCTAssertTrue(progress.contains("project?.taskCounts"))
        XCTAssertTrue(progress.contains("SessionProjectProgressBar(counts: counts"))
        XCTAssertTrue(progress.contains("SessionProjectCopy.pageProgress(done: counts.done, total: counts.total,"))
        XCTAssertEqual(progress.components(separatedBy: "running: runningCount").count - 1, 2)
        XCTAssertFalse(progress.contains("buckets.running"))
        let running = try slice(page, from: "private var runningCount: Int {", to: "\n    }")
        XCTAssertTrue(running.contains("sessions.filter { session in"))
        XCTAssertTrue(running.contains("if case .spinner = SessionStatusGlyph.make(for: session, watching: app.watches?.summary(for: session.id)).shape"))
        XCTAssertTrue(running.contains("}.count"))
        XCTAssertFalse(progress.contains("openProject()"),
                       "the progress line carries no link of its own (owner 10-06); the header button is the way in")
        XCTAssertFalse(progress.contains("chevron.right"))
        let open = try slice(page, from: "private func openProject() {", to: "\n    }")
        XCTAssertTrue(open.contains("app.openProjectFromConversation(address.projectID, overConsole: rowNavigation == .push)"),
                      "a phone pushes the project's page over the sessions page, so back returns to it")

        let row = try slice(page, from: "@ViewBuilder private func sessionRow(_ session: Session,", to: "\n    }")
        for part in ["SessionRow(session: session, navigation: rowNavigation,",
                     "let open: (() -> Void)? = rowNavigation == .push ? { openMember(session) } : nil",
                     "let scope: SessionView = session.effectiveLifecycleState == .completed ? .completed : .open",
                     "onTag: { taggingSession = session }",
                     "onShare: { sharingSession = session }", "onMove: moveAction(session)", "onOpen: open"] {
            XCTAssertTrue(row.contains(part), "member rows preserve `\(part)`")
        }
        // The shell is where the row is tagged, as it is for every row either list draws.
        let shell = code(try appSource("Views/SessionListRow.swift"))
        XCTAssertTrue(shell.contains(".tag(subject.id)"), "member rows are tag-driven in a column shell")
        let moveAction = try slice(page, from: "private func moveAction(_ session: Session) -> (() -> Void)? {", to: "\n    }")
        XCTAssertTrue(moveAction.contains("{ movingSession = session }"), "a member moves to a folder")
        XCTAssertFalse(row.contains("address.view"), "member actions and appearance use the session's lifecycle")
        let sessionActions = code(try appSource("Views/SessionRowActions.swift"))
        let move = try slice(sessionActions, from: "private var moveAction: RowSwipeAction? {", to: "\n    }")
        XCTAssertTrue(move.contains("membership.role != .coordinator { return nil }"), "a non-coordinator member cannot move its project")
    }

    /// The progress card stays clean without the retired project-header Landing card or Landings jobs sheet.
    func testTheProgressCardHasNoLegacyLandingCardOrJobsSheet() throws {
        let source = code(try appSource("Views/SessionProjectPage.swift"))
        let page = try slice(source, from: "struct SessionProjectPage: View {", to: "\n}\n")
        let first = try slice(page, from: "@ViewBuilder private var firstCard: some View {", to: "\n    }\n")
        XCTAssertTrue(first.contains("progressCard"))
        XCTAssertFalse(first.contains("landingCard"), "the legacy project-header Landing card is removed")
        XCTAssertTrue(first.contains("ProjectNotDoneCard(subject: subject, confirmedAt: app.projectSessionsConfirmedAt,"),
                      "a done project's ending still takes its place")
        let card = try slice(page, from: "private var progressBox: some View {", to: "\n    }")
        XCTAssertFalse(card.contains("landingLine"), "the landing is no longer a row inside the progress card")
        XCTAssertFalse(page.contains("ProjectLandingCardView"), "the legacy Landing card is removed")
        XCTAssertFalse(page.contains("ProjectLandingJobsSheet"), "the legacy Landing jobs sheet is removed")
        XCTAssertFalse(page.contains("ProjectLandingsWindowView"), "the legacy Landings ledger window is removed")
        XCTAssertFalse(page.contains("landingsRow"), "the legacy Landings sidebar row is removed")

        let app = code(try appSource("AppModel.swift"))
        let load = try slice(app, from: "func loadProjectSessions(_ address: SessionProjectAddress) async {", to: "\n    }")
        XCTAssertTrue(load.contains("projectSessionsIntegration = nil"), "another project's landing never shows here")
        XCTAssertFalse(load.contains("projectIntegration("), "the landing read does not wait behind the member lists")
        let integration = try slice(app, from: "func loadProjectIntegration(_ address: SessionProjectAddress) async {",
                                    to: "\n    }")
        XCTAssertTrue(integration.contains("let integration = try? await api.projectIntegration(address.projectID)"))
        let store = try XCTUnwrap(integration.range(of: "projectSessionsIntegration = integration"))
        let guardRange = try XCTUnwrap(integration.range(of: "guard projectSessionsAddress == address, !Task.isCancelled else { return }\n        if let integration"))
        XCTAssertLessThan(guardRange.lowerBound, store.lowerBound)
        XCTAssertTrue(integration.contains("projectSessionsIntegrationReadFailed = true"))
        let task = try slice(page, from: ".task(id: address) {", to: "\n        }")
        XCTAssertEqual(task.components(separatedBy: "await app.loadProjectIntegration(address)").count - 1, 2,
                       "the integration read runs on arrival and on every poll")

        let merge = try slice(source, from: "private struct ProjectMergeCardView: View {", to: "\n}\n")
        let row = try slice(merge, from: "@ViewBuilder private func landingRow(_ line: ProjectPage.LandingLine) -> some View {",
                            to: "\n    }\n")
        XCTAssertTrue(row.contains("merge.current?.cancelRequested == true")
                      && row.contains("PromotionCards.Words(l10n).stopRequestedClause"),
                      "a cancel asked for and not answered is the head's own clause")
        XCTAssertFalse(row.contains("chevron.right"),
                       "the merge card's landing row draws no disclosure chevron")
        XCTAssertEqual(merge.components(separatedBy: "if let landing { landingRow(landing) }").count - 1, 2,
                       "the checking and the merging card both draw the merge job row")
    }

    /// The merge into main lives on this page (owner decision 2026-10-06): its card under the
    /// progress card, its review hosted by the page itself. Its records are rows of the project's
    /// Landings window (owner 2026-10-27), which the page's Landings row opens.
    func testThePageCarriesTheMergeIntoMainUnderTheProgressCard() throws {
        let source = code(try appSource("Views/SessionProjectPage.swift"))
        let page = try slice(source, from: "struct SessionProjectPage: View {", to: "\n}\n")
        let order = try [
            XCTUnwrap(page.range(of: "            firstCard")?.lowerBound),
            XCTUnwrap(page.range(of: "            mergeCard")?.lowerBound),
            XCTUnwrap(page.range(of: "Section(SessionProjectCopy.Words(l10n).coordinatorSection)")?.lowerBound),
        ]
        XCTAssertEqual(order, order.sorted(), "the merge card sits between the first card and the coordinator")
        let merge = try slice(page, from: "private var merge: ProjectMergeModel? {", to: "\n    }")
        XCTAssertTrue(merge.contains("$0.projectID == address.projectID"),
                      "another project's merge must never show on this page")
        let card = try slice(page, from: "@ViewBuilder private var mergeCard: some View {", to: "\n    }\n")
        XCTAssertTrue(card.contains("ProjectMergeCard.shape(promotion: merge.current,"))
        XCTAssertTrue(card.contains("ProjectMergeCard.mergeLandingLine($0, now: context.date,"))
        XCTAssertTrue(card.contains("promotionReview = PromotionReviewTarget(id: $0)"))
        XCTAssertTrue(page.contains("ForEach(section.sessions) { session in sessionRow(session) }"),
                      "the timeline is the project's sessions alone")
        XCTAssertFalse(page.contains("mergeRow("), "no merge row on the timeline")
        XCTAssertFalse(source.contains("ProjectMergeTimelineRow"), "the timeline's merge row is gone")
        XCTAssertTrue(page.contains("PromotionReviewSheet(source: merge, promotionID: target.id)"),
                      "the page opens the conversation's own review, reading the page's model")
        let task = try slice(page, from: ".task(id: address) {", to: "\n        }")
        XCTAssertEqual(task.components(separatedBy: "await app.loadProjectMerge(address)").count - 1, 2,
                       "the merge is read on arrival and on every poll")

        let app = code(try appSource("AppModel.swift"))
        let load = try slice(app, from: "func loadProjectMerge(_ address: SessionProjectAddress, force: Bool = false) async {",
                             to: "\n    }")
        XCTAssertTrue(load.contains("projectSessionsMerge?.projectID != address.projectID"))
        XCTAssertTrue(load.contains("ProjectMergeModel(projectID: address.projectID, api: api)"))
        XCTAssertFalse(load.contains("async let"))
        let model = try appSource("ProjectMergeModel.swift")
        XCTAssertFalse(code(model).contains("async let"), "the model's reads follow loadProjectSessions' rule")
        XCTAssertEqual(try branches(of: "final class ProjectMergeModel: PromotionReviewSource", in: model), [])

        // The banner's press on a merge waiting for the owner opens this page, not the conversation.
        let banner = try slice(app, from: "func openNeedsYouItem(_ s: Session, _ item: SessionOwnerItem, projectInColumn: Bool = false) {",
                               to: "\n    }")
        XCTAssertTrue(banner.contains("if item.kind == .promotionApproval, let projectID = s.projectMembership?.projectId {"))
        XCTAssertTrue(banner.contains("return openProjectSessions(projectID, inColumn: projectInColumn)"))
    }

    /// The merge card has one moving mark, and it is the landing row's ring — the project page's
    /// Integrating mark, beside the word `fetching`. The merging head wears the same tile and merge
    /// mark as the asking card rather than a spinner (owner decision 2026-10-07): a spinner there
    /// said "work is happening" a fourth time, in a mark neither this card nor this app uses.
    func testTheMergingCardsHeadCarriesTheMergeMarkRatherThanASpinner() throws {
        let page = code(try appSource("Views/SessionProjectPage.swift"))
        let merging = try slice(page, from: "@ViewBuilder private func merging(_ view: ProjectPromotionView) -> some View {",
                                to: "\n    }\n")
        XCTAssertTrue(merging.contains("PromotionCards.pageTitle(view, l10n: l10n),") && merging.contains("symbol: \"arrow.triangle.merge\")"),
                      "the merge card's head keeps its page title unless a cancel is in")
        XCTAssertFalse(merging.contains("ProgressView"), "the landing row below is this card's moving mark")
    }

    /// The checking card ends on what a passing check leads to (owner decision 2026-10-15): under the
    /// merge job's row, in the merging card's quiet meta line.
    func testTheCheckingCardSaysWhatAPassingCheckLeadsToUnderTheMergeJobsRow() throws {
        let page = code(try appSource("Views/SessionProjectPage.swift"))
        let card = try slice(page, from: "private struct ProjectMergeCardView: View {", to: "\n}\n")
        let checking = try slice(card, from: "case .checking:\n", to: "case .asking:")
        let row = try XCTUnwrap(checking.range(of: "if let landing { landingRow(landing) }"))
        let line = try XCTUnwrap(checking.range(of: "if let line = PromotionCards.onPassLine(merge.current, l10n: l10n) {"))
        XCTAssertLessThan(row.lowerBound, line.lowerBound, "the line sits under the merge job's row")
        XCTAssertTrue(checking.contains("Text(line).font(.orbitMeta).foregroundStyle(.secondary)"))
    }

    /// A blocked candidate's card names what is in front of it — the landing holding the branch,
    /// off the project's own read — instead of leaving "Coordinator is resolving it" as the whole
    /// answer (the owner's report of 2026-10-08).
    func testTheBlockedCardNamesTheLandingInFrontOfIt() throws {
        let page = code(try appSource("Views/SessionProjectPage.swift"))
        let card = try slice(page, from: "private var mergeCard: some View {", to: "\n    }")
        XCTAssertTrue(card.contains("PromotionCards.blockedByLine(view, landings: $0.landTasks, l10n: l10n)"),
                      "the blocked card names who is in front of it, from the project's landings")
        let blocked = try slice(page, from: "@ViewBuilder private func blocked(_ view: ProjectPromotionView) -> some View {",
                                to: "\n    }\n")
        XCTAssertTrue(blocked.contains("PromotionCards.Words(l10n).blockedByLabel"),
                      "and it draws only when there is something to name")
    }

    /// A blocked candidate nobody holds draws no "Coordinator is resolving it": the press is read off
    /// the project's items as a holder — unread, the item, or nobody — and drawn only when there is
    /// somebody to name (2026-10-09, a card that said the coordinator was resolving work already on
    /// main). The card opens its whole review from Details, as the web strip's blocked card does.
    func testTheBlockedCardNamesNobodyWhenNobodyHoldsIt() throws {
        let page = code(try appSource("Views/SessionProjectPage.swift"))
        let blocked = try slice(page, from: "@ViewBuilder private func blocked(_ view: ProjectPromotionView) -> some View {",
                                to: "\n    }\n")
        XCTAssertTrue(blocked.contains("PromotionCards.holder(of: view.promotionId, in: merge.openItems)"))
        XCTAssertTrue(blocked.contains("if let resolving = PromotionCards.resolvingLine(holder, now: now, l10n: l10n) {"),
                      "the press is drawn only when somebody holds the candidate")
        XCTAssertTrue(blocked.contains("onDetails(view.promotionId)"), "and the whole card is a press away")

        let cards = code(try appSource("Views/ApprovalCards.swift"))
        let sheet = try slice(cards, from: "struct PromotionReviewSheet: View {", to: "\n}\n")
        XCTAssertTrue(sheet.contains("PromotionCards.holder(of: promotionID, in: source.promotionOpenItems)"))
        XCTAssertTrue(sheet.contains("if let resolving = PromotionCards.resolvingLine(holder, l10n: l10n) {"),
                      "the review's press says nobody's name either")
    }

    /// The merge's press and its receipt say the branch the candidate merges into — its own
    /// `upstreamRef`, by name — on this page's card, in the review and on the receipt, rather than a
    /// fixed "main" (web's `mergeTo(mainBranchName(promotion.upstreamRef))`, `Now on …`).
    func testTheMergeSaysTheBranchItMergesInto() throws {
        let page = code(try appSource("Views/SessionProjectPage.swift"))
        let asking = try slice(page, from: "@ViewBuilder private func asking(_ view: ProjectPromotionView) -> some View {",
                               to: "\n    }\n")
        XCTAssertTrue(asking.contains("Text(PromotionCards.mergeTo(RunSettings.mainBranchName(view.upstreamRef), l10n: l10n))"))

        let cards = code(try appSource("Views/ApprovalCards.swift"))
        let review = try slice(cards, from: "struct PromotionReviewSheet: View {", to: "\n}\n")
        for part in ["Text(PromotionCards.mergeTo(RunSettings.mainBranchName(view.upstreamRef), l10n: l10n))",
                     "CardRow(label: RunSettings.mainBranchName(view.upstreamRef),",
                     "PromotionTasksRow(label: PromotionCards.nowOnLabel(view, l10n: l10n),"] {
            XCTAssertTrue(review.contains(part), "the review keeps `\(part)`")
        }
        let receipt = try slice(cards, from: "struct PromotionReceiptSheet: View {", to: "\n}\n")
        XCTAssertTrue(receipt.contains("PromotionTasksRow(label: PromotionCards.nowOnLabel(promotion, l10n: l10n),"))
        for said in [page, review, receipt] {
            XCTAssertFalse(said.contains("\"Now on main\""), "the receipt names the branch it merged into")
            XCTAssertFalse(said.contains("Text(PromotionCards.mergeToMain)"), "the press names the branch it merges into")
        }
    }

    /// A read that failed with no rows in hand says why in one sentence, with Retry, and stays up
    /// through the page's 4-second polls rather than blinking out while each one is in flight.
    func testAFailedReadStaysUpWithItsReasonAndRetry() throws {
        let source = code(try appSource("Views/SessionProjectPage.swift"))
        let page = try slice(source, from: "struct SessionProjectPage: View {", to: "\n}\n")
        let overlay = try slice(page, from: ".overlay {", to: "\n        }")
        let failed = try slice(overlay, from: "if sessions.isEmpty, app.projectSessionsAddress == address, let failure = app.projectSessionsError {",
                               to: "} else if")
        XCTAssertFalse(failed.contains("projectSessionsLoading"))
        XCTAssertTrue(failed.contains("Text(CodexSignIn.sentence(failure))"))
        XCTAssertTrue(failed.contains("Button(l10n.t(OrbitL10n.Common.retry)) { Task { await app.loadProjectSessions(address) } }"))
    }

    /// The page never opens on nothing while the app holds the project's members: a new address
    /// opens on the Open list's members, a workspace list's rows and the Completed members its page
    /// last read (`SessionProjectMembersTests`), before any read answers, and the read replaces them.
    /// What the model holds for another address is never drawn, and nothing is counted before the
    /// page's own load has begun.
    func testThePageOpensOnWhatTheAppAlreadyHoldsRatherThanOnNone() throws {
        let app = code(try appSource("AppModel.swift"))
        let load = try slice(app, from: "func loadProjectSessions(_ address: SessionProjectAddress) async {", to: "\n    }")
        let entering = try slice(load, from: "if projectSessionsAddress != address {", to: "\n        }")
        XCTAssertTrue(entering.contains("projectSessions = SessionProjectMembers.members("))
        XCTAssertTrue(entering.contains("in: sessions + (agents?.allSessions ?? []) + (projectCompletedSessions[key] ?? []))"))
        XCTAssertFalse(load.contains("projectSessions = []"), "an address change no longer starts the page at 0")
        let opened = try XCTUnwrap(load.range(of: "projectSessions = SessionProjectMembers.members("))
        let read = try XCTUnwrap(load.range(of: "let rows = try await openRead.value + completedRead.value"))
        XCTAssertLessThan(opened.lowerBound, read.lowerBound, "the members are in hand before any read answers")
        XCTAssertTrue(load.contains("projectCompletedSessions[key] = members.filter { $0.effectiveLifecycleState != .open }"),
                      "coming back to the project opens on its Completed members too, and never on a landing")

        let source = code(try appSource("Views/SessionProjectPage.swift"))
        let page = try slice(source, from: "struct SessionProjectPage: View {", to: "\n}\n")
        XCTAssertTrue(page.contains("private var sessions: [Session] {")
                      && page.contains("(app.projectSessionsAddress == address ? app.projectSessions : []).filter { !$0.isLanding }"),
                      "another address's rows are never drawn as this page's, and a landing row is no member")
        let title = try slice(page, from: "private var title: some View {", to: "\n    }")
        XCTAssertFalse(title.contains("app.projectSessionsLoading"),
                       "the first frame, before the page's load has begun, counts nothing")
    }

    /// The page's reads run side by side, each on its own 4-second poll, so nothing waits behind the
    /// member lists; and a poll of the members asks for neither list again unless something moved —
    /// the Open members are the app's Open list's, the Completed list is read again only for a member
    /// that left Open or after `SessionProjectMembers.completedRefresh`.
    func testThePagesReadsRunSideBySideAndAPollAsksForNoListThatDidNotMove() throws {
        let source = code(try appSource("Views/SessionProjectPage.swift"))
        let page = try slice(source, from: "struct SessionProjectPage: View {", to: "\n}\n")
        let task = try slice(page, from: ".task(id: address) {", to: "\n        }")
        XCTAssertTrue(task.contains("await withTaskGroup(of: Void.self) { group in"))
        XCTAssertFalse(task.contains("async let"), "project reads avoid async-let teardown")
        XCTAssertEqual(task.components(separatedBy: "group.addTask { @MainActor in").count - 1, 5)
        for reads in ["await app.loadProjectSessions(address)\n                    await ViewPoll.run(app, every: 4, inFlight: { 4 }) { await app.pollProjectSessions(address) }",
                      "await app.loadProjectIntegration(address)\n                    await ViewPoll.run(app, every: 15, hints: { app.projectHints },\n                                       inFlight: { app.projectSessionsLandingRunning ? 4 : nil }) {\n                        await app.loadProjectIntegration(address)",
                      "await loadActiveLanding()\n                    await ViewPoll.run(app, every: 15, hints: { app.projectHints },\n                                       inFlight: { pageActiveLanding != nil ? 4 : nil }) {\n                        await loadActiveLanding()\n                    }",
                      "await app.loadProjectMerge(address)\n                    await ViewPoll.run(app, every: 15, hints: { app.projectHints },\n                                       inFlight: { app.projectSessionsMergeRunning ? 4 : nil }) {\n                        await app.loadProjectMerge(address)",
                      "await app.projects?.load()\n                    await app.loadProjectStart(address)\n                    await app.loadProjectDone(address)\n                    await ViewPoll.run(app, every: 4, hints: { app.projectHints }) {\n                        await app.loadProjectStart(address)\n                        await app.loadProjectDone(address)\n                    }"] {
            XCTAssertTrue(task.contains(reads), "a read of its own: `\(reads)`")
        }
        let refresh = try slice(page, from: ".refreshable {", to: "\n        }")
        for part in ["await withTaskGroup(of: Void.self) { group in",
                     "group.addTask { @MainActor in await app.loadProjectSessions(address) }",
                     "group.addTask { @MainActor in await app.loadProjectIntegration(address) }",
                     "group.addTask { @MainActor in await app.loadProjectMerge(address, force: true) }",
                     "group.addTask { @MainActor in await app.loadProjectStart(address) }",
                     "group.addTask { @MainActor in await app.loadProjectDone(address) }"] {
            XCTAssertTrue(refresh.contains(part), "pull to refresh keeps `\(part)`")
        }

        let app = code(try appSource("AppModel.swift"))
        let members = try slice(app, from: "func pollProjectSessions(_ address: SessionProjectAddress) async {", to: "\n    }")
        XCTAssertTrue(members.contains("guard projectSessionsError == nil, let readAt = projectSessionsReadAt, openListAnswered else {\n"
                                       + "            return await loadProjectSessions(address)\n        }"),
                      "until a read has answered, or before the server answered the app's Open list, a poll is the read")
        XCTAssertTrue(members.contains("SessionProjectMembers.poll(")
                      && members.contains("shown: projectSessions.filter { !$0.isLanding },"))
        XCTAssertTrue(members.contains("openList: sessions"))
        XCTAssertTrue(members.contains("if poll.members != projectSessions { projectSessions = poll.members }"),
                      "a poll that changed nothing redraws nothing")
        XCTAssertFalse(members.contains("view: .open"), "the Open members are the app's Open list's")
        let due = try XCTUnwrap(members.range(of: "guard poll.moved || Date().timeIntervalSince(readAt) >= SessionProjectMembers.completedRefresh else { return }"))
        let completed = try XCTUnwrap(members.range(of: "try await api.listSessions(view: .completed, projectId: address.projectID,"))
        XCTAssertLessThan(due.lowerBound, completed.lowerBound, "the Completed list is asked for only when it may have moved")
        XCTAssertFalse(members.contains("async let"))

        let model = code(try appSource("ProjectMergeModel.swift"))
        let merge = try slice(model, from: "func load(force: Bool = false) async {", to: "\n    }")
        let started = try ["let mergedRead: Task<[ProjectPromotionView], Error>? = mergedDue",
                           "let itemsRead: Task<ProjectOpenItemsView, Error>? = itemsDue",
                           "let criteriaRead: Task<ProjectCriteriaDocument, Error>? = criteriaDue"].map {
            try XCTUnwrap(merge.range(of: $0)?.lowerBound, "`\($0)`")
        }
        let firstWait = try XCTUnwrap(merge.range(of: "try? await mergedRead?.value")?.lowerBound)
        XCTAssertTrue(started.allSatisfy { $0 < firstWait }, "the merge card's follow-up reads go side by side")
    }

    /// A paused project says so under the progress line, with the row's own Resume.
    func testAPausedProjectOffersResumeUnderTheProgressLine() throws {
        let source = code(try appSource("Views/SessionProjectPage.swift"))
        let page = try slice(source, from: "struct SessionProjectPage: View {", to: "\n}\n")
        XCTAssertTrue(try slice(page, from: "private var progressBox: some View {", to: "\n    }").contains("pausedLine"))
        XCTAssertTrue(try slice(page, from: "private var columnProgress: some View {", to: "\n    }").contains("pausedLine"),
                      "the iPad's column has it too")
        let bar = "SessionProjectProgressBar(counts: counts, running: runningCount, paused: SessionProjectPause(project) != nil)"
        XCTAssertEqual(page.components(separatedBy: bar).count - 1, 2, "both layouts draw a paused project's bar grey")
        let row = try slice(page, from: "@ViewBuilder private var pausedLine: some View {", to: "private func openStart(")
        for part in ["pause.line(project, now: Date(), l10n: l10n).text", "SessionProjectCopy.Words(l10n).resume",
                     ".disabled(resuming)", "app.resumeProject(project.id, title: project.title, calls: calls)"] {
            XCTAssertTrue(row.contains(part), "the paused row keeps `\(part)`")
        }
    }

    /// A project nobody has started says so on its progress line and offers its start under it
    /// (docs/mocks/project-start-sessions-page): the project page's own rule, the start card over
    /// this page, and the open items read only while the sidebar says nobody has started it.
    func testAProjectNobodyStartedOffersItsStartUnderTheProgressLine() throws {
        let raw = try appSource("Views/SessionProjectPage.swift")
        let source = code(raw)
        let page = try slice(source, from: "struct SessionProjectPage: View {", to: "\n}\n")
        let card = try slice(page, from: "private var progressBox: some View {", to: "\n    }")
        let order = try ["progressLine", "startLine"].map {
            try XCTUnwrap(card.range(of: $0)?.lowerBound)
        }
        XCTAssertEqual(order, order.sorted(), "the start sits under the progress line, inside the card")
        let progress = try slice(page, from: "private var progressLine: some View {", to: "\n    }")
        XCTAssertTrue(progress.contains("notStarted ? SessionProjectCopy.pageNotStarted(tasks: counts.total, l10n: l10n)"))
        let notStarted = try slice(page, from: "private var notStarted: Bool {", to: "\n    }")
        XCTAssertTrue(notStarted.contains("project?.status == .open && project?.started == false"))
        let rule = try slice(page, from: "private var startRow: StartProject.PageRow? {", to: "\n    }")
        XCTAssertTrue(rule.contains("StartProject.pageRow(status: project.status, started: project.started,"),
                      "the project page's own rule decides the row")
        XCTAssertTrue(rule.contains("openItems: app.projectSessionsOpenItems)"))

        let row = try slice(page, from: "@ViewBuilder private var startLine: some View {",
                            to: "private func openStart(")
        let asked = try slice(row, from: "case .asked(let item):", to: "case .own:")
        for part in ["Circle().fill(Color.orange)", "Text(StartProject.Words(l10n).readyToStart)",
                     "SessionProjectCopy.startAsked(ago, l10n: l10n)",
                     // Directly into the main branch the start card opens with, off the integration read
                     // the landing line under it holds — web's `startMainBranch(settings.upstreamRef, standing)`.
                     "SessionProjectCopy.startSuggestion(settings, main: StartProject.mainBranch(",
                     "suggested: settings.upstreamRef, standing: app.projectSessionsIntegration)",
                     "SessionProjectCopy.Words(l10n).startReview", ".buttonStyle(.borderedProminent)", "openStart(.asked)"] {
            XCTAssertTrue(asked.contains(part), "the coordinator's request keeps `\(part)`")
        }
        let own = try slice(row, from: "case .own:", to: ".buttonBorderShape(.capsule)")
        for part in ["SessionProjectCopy.Words(l10n).startNotAsked", "Text(StartProject.PageWords(l10n).rowOwn)",
                     ".buttonStyle(.bordered)", "openStart(.own)"] {
            XCTAssertTrue(own.contains(part), "the owner's own start keeps `\(part)`")
        }
        XCTAssertFalse(row.contains("needsYouBadge"), "a start request is counted nowhere, so it carries no badge")
        XCTAssertFalse(row.contains(".background("), "the row sits on the progress card's own grey")

        let sheet = try slice(page, from: ".sheet(item: $startSheet) { sheet in", to: ".task(id: address) {")
        XCTAssertTrue(sheet.contains("app.projects?.detail(address.projectID)"))
        XCTAssertTrue(sheet.contains("case .asked: RequestedStartProjectSheet(store: store"))
        XCTAssertTrue(sheet.contains("case .own: OwnerStartProjectSheet(store: store"))
        XCTAssertTrue(sheet.contains(".task { await store.load() }"), "the card's reads are refreshed as it opens")
        let task = try slice(page, from: ".task(id: address) {", to: "\n        }")
        XCTAssertEqual(task.components(separatedBy: "await app.loadProjectStart(address)").count - 1, 2,
                       "the start is read on arrival and on every poll")

        let requested = try slice(source, from: "private struct RequestedStartProjectSheet: View {", to: "\n}\n")
        XCTAssertTrue(requested.contains("StartProject.live(openItems: store.openItems, started: $0.started)"))
        XCTAssertTrue(requested.contains("askedAt: row.waitingSince,"))
        XCTAssertTrue(requested.contains("requestId: itemID"), "the press answers the request it was drawn for")
        XCTAssertFalse(requested.contains("onChatAbout"), "Chat about this stays the conversation's")
        XCTAssertEqual(try branches(of: "private struct RequestedStartProjectSheet: View", in: raw), [])

        let app = code(try appSource("AppModel.swift"))
        let load = try slice(app, from: "func loadProjectStart(_ address: SessionProjectAddress) async {",
                             to: "\n    }")
        XCTAssertFalse(load.contains("row?.started == false"),
                       "the latest decline remains readable after the project starts")
        XCTAssertFalse(load.contains("AWAITING_DECISION"),
                       "the Landings group's holders are gone with the group (owner 2026-10-27)")
        XCTAssertTrue(load.contains("api.projectOpenItems(projectID: address.projectID)"))
        XCTAssertTrue(load.contains("projectSessionsAddress == address, !Task.isCancelled"))
        XCTAssertFalse(load.contains("async let"))
        let sessions = try slice(app, from: "func loadProjectSessions(_ address: SessionProjectAddress) async {",
                                 to: "\n    }")
        XCTAssertTrue(sessions.contains("projectSessionsOpenItems = nil"), "another project's request never shows here")
    }

    /// The page's own ending (docs/mocks/project-done-sessions-page, owner decision 2026-10-10): a
    /// project that is done draws the settled card the conversation draws, in the progress card's
    /// place — from the project document read the page keeps for that state and nothing else.
    func testAProjectThatIsDoneDrawsItsEndingInTheProgressCardsPlace() throws {
        let raw = try appSource("Views/SessionProjectPage.swift")
        let source = code(raw)
        let page = try slice(source, from: "struct SessionProjectPage: View {", to: "\n}\n")
        let card = try slice(page, from: "@ViewBuilder private var firstCard: some View {", to: "\n    }")
        XCTAssertTrue(card.contains("if let subject = doneSubject, ProjectPage.drawsEnding(subject) {"),
                      "the shared rule — DONE, and a projection to tally — decides the card")
        XCTAssertTrue(card.contains("ProjectNotDoneCard(subject: subject, confirmedAt: app.projectSessionsConfirmedAt,"),
                      "the settled card the conversation draws, asked nothing and waiting on nobody")
        XCTAssertTrue(card.contains("await store.setStatus(.open)"), "reuse the project page's owner Reopen press")
        XCTAssertTrue(card.contains("await app.loadProjectDone(address)"), "refresh the ending after a successful press")
        XCTAssertTrue(card.contains("} else {\n            progressCard\n        }"),
                      "and the progress card wherever the ending does not stand")
        let subject = try slice(page, from: "private var doneSubject: ProjectDoneSubject? {", to: "\n    }")
        XCTAssertTrue(subject.contains("app.projectSessionsAddress == address ? app.projectSessionsDone : nil"),
                      "never what the model still holds for another address")

        let app = code(try appSource("AppModel.swift"))
        let load = try slice(app, from: "func loadProjectDone(_ address: SessionProjectAddress) async {",
                             to: "\n    }")
        XCTAssertTrue(load.contains("guard row?.status != .open else {"),
                      "the sidebar's rows are the Open projects: only a project that may be done is read")
        XCTAssertTrue(load.contains("api.projectCriteria(projectID: address.projectID)"))
        XCTAssertTrue(load.contains("projectSessionsAddress == address, !Task.isCancelled"))
        XCTAssertTrue(load.contains("projectSessionsDone = document.doneSubject"))
        XCTAssertTrue(load.contains("api.acceptanceConfirmation(projectID: address.projectID)"))
        XCTAssertTrue(load.contains("confirmation = standing?.confirmation"))
        XCTAssertFalse(load.contains("async let"))
        let sessions = try slice(app, from: "func loadProjectSessions(_ address: SessionProjectAddress) async {",
                                 to: "\n    }")
        XCTAssertTrue(sessions.contains("projectSessionsDone = nil"), "another project's ending never shows here")
        let task = try slice(page, from: ".task(id: address) {", to: "\n        }")
        XCTAssertEqual(task.components(separatedBy: "await app.loadProjectDone(address)").count - 1, 2,
                       "the ending is read on arrival and on every poll")
    }

    /// The page is compiled for iOS and macOS alike: on the iPad it takes the list column; on the
    /// Mac it stands as a right-hand column beside the conversation (matching web desktop), leaving
    /// the workspace's session list in place and pairing with the conversation header's toggle button.
    func testTheProjectUILayerIsCompiledForIOSAndTheMac() throws {
        let page = try appSource("Views/SessionProjectPage.swift")
        for part in ["struct SessionProjectRowView: View", "struct SessionProjectListRow: View",
                     "struct SessionProjectPage: View"] {
            XCTAssertEqual(try branches(of: part, in: page), [])
        }
        let app = code(try appSource("AppModel.swift"))
        for part in ["func openProjectSessions(_ address: SessionProjectAddress)",
                     "func leaveProjectSessions(_ projectID: String? = nil)",
                     "func loadProjectSessions(_ address: SessionProjectAddress)",
                     "func pollProjectSessions(_ address: SessionProjectAddress)",
                     "func loadProjectIntegration(_ address: SessionProjectAddress)",
                     "func loadProjectDone(_ address: SessionProjectAddress)",
                     "var projectSessionsColumn: SessionProjectAddress?"] {
            XCTAssertEqual(try branches(of: part, in: app), [])
        }
        let agents = code(try appSource("Views/AgentsView.swift"))
        let macListColumn = try slice(agents, from: "            #else\n            workspaceList",
                                      to: "            #endif")
        XCTAssertFalse(macListColumn.contains("SessionProjectPage("),
                       "the Mac keeps the workspace session list in the middle column")
        let main = code(try appSource("Views/MainView.swift"))
        let panel = try slice(main, from: "struct MacPagePanel: View {", to: "private var showsDetail: Bool")
        XCTAssertTrue(panel.contains("let dockedProjectAddress: SessionProjectAddress? = (showsProjectColumnHost && !dockedTask && !overlayTask && !model.macProjectColumnOverlay)"),
                      "the Mac draws the project sessions column as a separate rounded panel beside the conversation when wide enough")
        XCTAssertTrue(panel.contains("let overlayProjectAddress: SessionProjectAddress? = (showsProjectColumnHost && !dockedTask && !overlayTask && model.macProjectColumnOverlay)"),
                      "and floats it as a rounded overlay panel when unfolded on demand in a narrow window (board 4)")
        XCTAssertTrue(panel.contains("MacRightSidebarDocked(sizing: .resizable(width: projectColWidthBinding, range: projectColRange)"),
                      "docked project panel sits across the shared 8pt canvas gap resize handle matching web")
        XCTAssertTrue(panel.contains("SessionProjectPage(address: address, rowNavigation: .selection)"),
                      "the docked panel renders SessionProjectPage with no ✕")
        XCTAssertEqual(panel.components(separatedBy: "onClose: { model.setMacProjectColumnFolded(true) })").count - 1, 1,
                       "only the floating column has a ✕, which folds it")
        let detail = try slice(agents, from: "struct AgentConsoleDetail: View {", to: "struct NewSessionView: View {")
        XCTAssertEqual(detail.components(separatedBy: "SessionProjectPage(").count - 1, 2,
                       "only the iPad's docked and floating columns")
        XCTAssertEqual(try branches(of: "SessionProjectPage(", in: detail), ["os(iOS)"],
                       "the Mac's AgentConsoleDetail must not embed SessionProjectPage inside the first panel")
        let entry = code(try appSource("Views/SessionListRow.swift"))
        XCTAssertTrue(entry.contains("app.openMacProjectRow(row, address: address)"),
                      "clicking a project row on the Mac opens the conversation beside the project column")
        let console = code(try appSource("Views/Console/ConsoleView.swift"))
        XCTAssertTrue(console.contains("macProjectSessionsButton(projectID, session: session)"),
                      "the Mac conversation header carries the Project sessions toggle button")
        XCTAssertEqual(try branches(of: "struct SessionProjectListRow: View", in: page), [],
                       "the Mac's list draws the project row too")
        XCTAssertTrue(agents.contains("SessionListEntryRow("), "and through the one entry builder")
    }

    /// Where a project has no row (owner 2026-11-07, docs/mocks/project-rows-by-workspace, option A), a
    /// member is a row of its own: the project row's chip leads its second line, read out as the web's
    /// hover; its long press opens the project's sessions; it moves on its own; and the iPad's arrow keys
    /// reach it as they reach any tagged row. The Mac's row leads with it too (owner 2026-11-29); the
    /// project's own page draws no mark.
    func testAMemberWhoseProjectHasNoRowHereCarriesTheMarkAndSessions() throws {
        let agents = code(try appSource("Views/AgentsView.swift"))
        let rowView = try slice(agents, from: "struct AgentSessionRow: View {", to: "private func lineColor(")
        XCTAssertTrue(rowView.contains("var projectMark: SessionProjectMark? = nil"))
        for layout in ["private var regularIOSRow: some View {", "private var compactRow: some View {"] {
            let body = try slice(rowView, from: layout, to: "\n    }")
            let second = try slice(body, from: "HStack(spacing: 7) {", to: "preview")
            let lines = second.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }
            XCTAssertEqual(lines.dropFirst().first, "if let projectMark { SessionProjectMarkChip(mark: projectMark) }",
                           "\(layout) leads its second line with the mark")
        }
        let mac = try slice(rowView, from: "        #else\n        HStack(spacing: 0) {", to: "        #endif")
        let macLine = try slice(mac, from: "HStack(spacing: 7) {", to: "Text(line.text)")
        XCTAssertEqual(macLine.split(separator: "\n").map { $0.trimmingCharacters(in: .whitespaces) }.dropFirst().first,
                       "if let projectMark { SessionProjectMarkChip(mark: projectMark) }",
                       "the Mac's row leads its second line with the mark")
        XCTAssertEqual(try branches(of: "SessionProjectMarkChip(mark: projectMark)", in: rowView), ["!os(iOS)"],
                       "the first draw is the Mac's, in the body's #else")

        let page = code(try appSource("Views/SessionProjectPage.swift"))
        let chip = try slice(page, from: "struct SessionProjectMarkChip: View {", to: "\n}\n")
        // The project's abbreviation, not its progress (owner 2026-11-29, docs/mocks/session-row-project-abbr).
        XCTAssertTrue(chip.contains("Text(name.isEmpty ? mark.status.localizedLabel(l10n) : name)"), "the mark names its project")
        XCTAssertFalse(chip.contains("SessionProjectProgressChip") || chip.contains("SessionProjectProgressBar"),
                       "no progress drawn on the mark")
        XCTAssertTrue(chip.contains(".accessibilityLabel(mark.localizedHint(l10n))"), "read out as the web's hover says it")
        XCTAssertTrue(chip.contains(".help(mark.localizedHint(l10n))"), "and shown as it, under a pointer")
        XCTAssertFalse(chip.contains("Button") || chip.contains("onTapGesture"), "not a press of its own on a phone")
        XCTAssertEqual(try branches(of: "struct SessionProjectMarkChip: View {", in: page), [])

        // The one entry builder hands a marked member to the one session row, with the project's
        // sessions as its long press, and the shell tags it like any row.
        let entry = try slice(code(try appSource("Views/SessionListRow.swift")),
                              from: "struct SessionListEntryRow: View {", to: "\n}\n")
        XCTAssertTrue(entry.contains("projectMark: mark,"))
        XCTAssertTrue(entry.contains("onSessions: mark.map { mark in"))
        XCTAssertTrue(entry.contains("app.openProjectSessions(SessionProjectAddress(projectID: mark.projectId,"))
        let row = try slice(code(try appSource("Views/SessionRowActions.swift")),
                            from: "struct SessionRow: View {", to: "\n}\n")
        XCTAssertTrue(row.contains("projectMark: projectMark)"), "the row draws the mark")
        XCTAssertTrue(row.contains("if let onSessions {"), "and offers the project's sessions")
        XCTAssertTrue(row.contains("Button(action: onSessions)"))
        XCTAssertTrue(try slice(code(try appSource("Views/SessionListRow.swift")),
                                from: "    @ViewBuilder private var wrapped: some View {",
                                to: "    private var label: some View {").contains(".tag(subject.id)"))

        let actions = code(try appSource("Views/SessionRowActions.swift"))
        let menu = try slice(actions, from: "@ViewBuilder private var menu: some View {", to: "\n    }")
        let sessions = try XCTUnwrap(menu.range(
            of: "Button(action: onSessions) { Label(SessionProjectCopy.Words(l10n).sessions, systemImage: \"list.bullet\") }"))
        let rename = try XCTUnwrap(menu.range(of: "if !isTrash { renameButton }"))
        XCTAssertLessThan(sessions.lowerBound, rename.lowerBound, "Sessions comes first")
        XCTAssertTrue(try slice(menu, from: "if let onSessions {", to: "renameButton").contains("Section {"),
                      "in a group of its own")
        let move = try slice(actions, from: "private var moveAction: RowSwipeAction? {", to: "\n    }")
        XCTAssertTrue(move.contains("if onSessions == nil, let membership = session.projectMembership, membership.role != .coordinator { return nil }"),
                      "a member whose project has no row here moves on its own")

        let memberRow = try slice(page, from: "@ViewBuilder private func sessionRow(_ session: Session,", to: "\n    }")
        XCTAssertFalse(memberRow.contains("projectMark") || memberRow.contains("onSessions"),
                       "the project's own page draws its members unmarked")
    }

    // MARK: the phone's project sessions button and sheet (owner 2026-11-11, board 5)

    /// The coordinator's conversation and every member's: the button sits left of the ⋯ menu on a
    /// phone's stack, for any session with a project, and draws the glyph, the count and its label.
    func testTheConversationsNavigationBarCarriesTheProjectSessionsButton() throws {
        let console = code(try appSource("Views/Console/ConsoleView.swift"))
        let body = try slice(console, from: "private func consoleBody(", to: "struct TranscriptView: View {")
        let toolbar = try slice(body, from: "if opensPagesOverConsole,", to: ".sessionRenameAlert(")
        XCTAssertTrue(toolbar.contains("let projectID = SessionProjectSheet.projectID(of: appModel.session(id: sessionID))"),
                      "any member of a project, coordinator or not, carries the button")
        let button = try XCTUnwrap(toolbar.range(of: "ToolbarItem(placement: .topBarTrailing) { projectSessionsButton(projectID) }"))
        let menu = try XCTUnwrap(toolbar.range(of: "sessionMenu(session)"))
        XCTAssertLessThan(button.lowerBound, menu.lowerBound, "the button sits left of the ⋯ menu")
        XCTAssertEqual(try branches(of: "projectSessionsButton(projectID) }", in: console), ["os(iOS)"],
                       "the Mac's window toolbar is unchanged")

        let draw = try slice(console, from: "private func projectSessionsButton(_ projectID: String) -> some View {",
                             to: ".accessibilityIdentifier(\"project-sessions-button\")")
        XCTAssertEqual(try branches(of: "private func projectSessionsButton(", in: console), ["os(iOS)"])
        for part in ["let count = appModel.projectSessionCount(projectID)",
                     "Image(systemName: SessionProjectSheet.glyph)",
                     "if let count { Text(\"\\(count)\").monospacedDigit() }",
                     ".accessibilityLabel(l10n.t(OrbitL10n.Sessions.projectSessionsButton))",
                     "address: appModel.projectSheetAddress(projectID, session: appModel.session(id: sessionID)))"] {
            XCTAssertTrue(draw.contains(part), "the button carries `\(part)`")
        }
        // The conversation reads the project's page as it appears, at the address the sheet will
        // open, so the count is the sheet's before the sheet is ever presented.
        let read = try slice(console, from: ".task(id: projectButtonReadAddress) {", to: ".sheet(item: $projectSheet")
        XCTAssertTrue(read.contains("await pollProjectButton(projectButtonReadAddress)"))
        XCTAssertTrue(console.contains(".task(id: macProjectButtonReadAddress) {\n            await pollProjectButton(macProjectButtonReadAddress)"),
                      "the Mac's header button is kept current by the same reads")
        let polled = try slice(console, from: "private func pollProjectButton(_ address: SessionProjectAddress?) async {",
                               to: "\n    }")
        XCTAssertTrue(polled.contains("guard let address else { return }\n        await appModel.loadProjectSessions(address)"))
        // While the sheet is open its page reads these itself: the conversation's reads stop.
        let readAddress = try slice(console, from: "private var projectButtonReadAddress: SessionProjectAddress? {", to: "\n    }")
        XCTAssertTrue(readAddress.contains("projectSheet == nil ? projectSheetAddress : nil"))
        // The button's spinner (owner 2026-11-17, option C): anything the sheet shows as active,
        // polled as the page polls it so it moves with the sheet closed.
        XCTAssertTrue(draw.contains("let active = appModel.projectActive(projectID)"))
        XCTAssertTrue(draw.contains("if active {\n                    SpinnerGlyph(color: .accentColor)"))
        for poll in ["await appModel.pollProjectSessions(address)", "await appModel.loadProjectIntegration(address)",
                     "await appModel.loadProjectMerge(address)"] {
            XCTAssertTrue(polled.contains(poll), "the conversation keeps `\(poll)` current for the button")
        }
        let running = try slice(code(try appSource("AppModel.swift")),
                                from: "func projectActive(_ projectID: String) -> Bool {", to: "\n    }")
        for part in ["projectSessionsLandingRunning", "integration.queuedCount", "projectSessionsMergeRunning",
                     "glyph.shape == .spinner || glyph.pulse"] {
            XCTAssertTrue(running.contains(part), "the dot reads `\(part)`")
        }
        let address = try slice(console, from: "private var projectSheetAddress: SessionProjectAddress? {", to: "\n    }")
        XCTAssertTrue(address.contains("guard opensPagesOverConsole else { return nil }"), "a phone's stack only")
        XCTAssertTrue(address.contains("SessionProjectSheet.projectID(of: session).map { appModel.projectSheetAddress($0, session: session) }"))
    }

    /// The sheet: the project's sessions page itself, in a stack of its own, medium and large,
    /// opening at large every time (owner 2026-12-01).
    func testTheButtonPresentsTheSessionsPageAsAMediumAndLargeSheet() throws {
        let console = code(try appSource("Views/Console/ConsoleView.swift"))
        // `.sheet(item:)`: the address rides with the presentation. Read from a second state by a
        // `.sheet(isPresented:)`, it was still nil when the sheet first built (an empty sheet on the
        // simulator, round 4 of this task's probe).
        let sheet = try slice(console, from: ".sheet(item: $projectSheet, onDismiss: {",
                              to: ".presentationDragIndicator(.visible)")
        XCTAssertEqual(try branches(of: ".sheet(item: $projectSheet", in: console), ["os(iOS)"])
        XCTAssertFalse(console.contains("showsProjectSheet"))
        for part in ["}) { target in", "NavigationStack {",
                     "SessionProjectPage(address: target.address, leaveSheet: { action in",
                     "afterProjectSheet = action", "projectSheet = nil",
                     ".environment(appModel)", ".presentationDetents([.medium, .large], selection: $projectSheetDetent)"] {
            XCTAssertTrue(sheet.contains(part), "the sheet carries `\(part)`")
        }
        XCTAssertTrue(console.contains("@State private var projectSheetDetent: PresentationDetent = .large"))
        let press = try slice(console, from: "return Button {", to: "projectSheet = ProjectSheetTarget(")
        XCTAssertTrue(press.contains("projectSheetDetent = .large"), "each press opens it at large again")
        // What a press inside opens runs once the sheet has gone, not under it.
        let dismiss = try slice(sheet, from: "onDismiss: {", to: "}) {")
        XCTAssertTrue(dismiss.contains("let action = afterProjectSheet"))
        XCTAssertTrue(dismiss.contains("afterProjectSheet = nil"))
        XCTAssertTrue(dismiss.contains("action?()"))
    }

    /// In the sheet, a member closes it and opens that member in the conversation's place; the
    /// sheet's ✕ only closes it; every other way out of the page closes it first.
    func testPickingAMemberInTheSheetClosesItAndOpensThatMember() throws {
        let page = code(try appSource("Views/SessionProjectPage.swift"))
        XCTAssertTrue(page.contains("var leaveSheet: ((@escaping () -> Void) -> Void)? = nil"))
        let member = try slice(page, from: "private func openMember(_ session: Session) {", to: "\n    }")
        XCTAssertTrue(member.contains("if leaveSheet != nil {"))
        XCTAssertTrue(member.contains("go { app.openProjectMemberFromSheet(session) }"))
        XCTAssertTrue(member.contains("app.openProjectMember(session, push: true)"),
                      "the pushed page keeps its own way; a column's selection switches only the conversation")
        let go = try slice(page, from: "private func go(_ action: @escaping () -> Void) {", to: "\n    }")
        XCTAssertTrue(go.contains("if let leaveSheet { leaveSheet(action) } else { action() }"))
        let row = try slice(page, from: "@ViewBuilder private func sessionRow(_ session: Session,", to: "\n    }")
        XCTAssertTrue(row.contains("let open: (() -> Void)? = rowNavigation == .push ? { openMember(session) } : nil"),
                      "the coordinator's and members' rows press through the shared shell")
        XCTAssertTrue(row.contains("SessionRow(session: session, navigation: rowNavigation,"))
        XCTAssertTrue(page.contains("{ openMember(coordinator) }"), "the merge card's coordinator link")
        XCTAssertTrue(page.contains("go { app.openProjectFromConversation(address.projectID, overConsole: rowNavigation == .push) }"))
        let close = try slice(page, from: "if leaveSheet != nil {\n                ToolbarItem(placement: .topBarLeading) {", to: ".accessibilityLabel(l10n.t(OrbitL10n.Common.close))")
        XCTAssertTrue(close.contains("Button { leaveSheet?({}) } label: { Image(systemName: \"xmark\") }"))

        let app = code(try appSource("AppModel.swift"))
        let open = try slice(app, from: "func openProjectMemberFromSheet(_ session: Session) {", to: "\n    }")
        XCTAssertTrue(open.contains("sessionDetails.store(session)"), "a member of another workspace opens from its record")
        XCTAssertTrue(open.contains("nav.switchConsole(to: .console(sessionID: session.id, origin: .list))"))
        let count = try slice(app, from: "func projectSessionCount(_ projectID: String) -> Int? {", to: "\n    }")
        XCTAssertTrue(count.contains("page: projectSessionsAddress.map { ($0.projectID, projectSessions) }"))
        XCTAssertTrue(count.contains("answered: projectSessionsReadAt != nil"))
        let sheetAddress = try slice(app, from: "func projectSheetAddress(_ projectID: String, session: Session?) -> SessionProjectAddress {", to: "\n    }")
        XCTAssertTrue(sheetAddress.contains("SessionProjectSheet.address(projectID: projectID, shown: projectSessionsAddress,"))
        XCTAssertEqual(try branches(of: "func openProjectMemberFromSheet(", in: app), ["os(iOS)"])
    }
}
