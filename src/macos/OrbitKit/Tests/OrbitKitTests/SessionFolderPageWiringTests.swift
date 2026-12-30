import Foundation
import XCTest
@testable import OrbitKit

/// The iOS folders' surfaces (docs/session-folders-move-design.md §3.3–3.4): the folder rows at the
/// top of a workspace's session list — only in Open and Completed, never in Trash or under a tag
/// grouping — the folder page they open (its title, its ⋯ and its ✎), where the new session's
/// `folderId` rides, and the two shells' different ways in and out. The Mac draws them as the iPad
/// does, in its session column, as web's list does; only Move to a folder stays iOS's.
///
/// SwiftUI doesn't exist on Linux, so nothing here compiles the shells. Each check reads the part of
/// the source it is about and asks which `#if` branch that part sits in.
final class SessionFolderPageWiringTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String {
            "\(path) wasn't found above this test. If it moved, point this check at its new home — "
                + "don't delete the check."
        }
    }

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

    private func slice(_ text: String, from start: String, to end: String,
                       file: StaticString = #filePath, line: UInt = #line) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`", file: file, line: line)
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`", file: file, line: line)
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    /// The text without its comment lines, which are free to talk about what the code must not do.
    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    /// The conditional-compilation branches `needle` sits in, outermost first: `os(iOS)` inside an
    /// `#if os(iOS)`, `!os(iOS)` inside its `#else`. Empty means every platform compiles it.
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

    // MARK: the list's folder rows

    /// The folder rows are the list's very first rows, and the sessions filed in a folder are drawn
    /// behind its row rather than in the time sections below (§3.3).
    func testTheFolderRowsLeadTheListAndTakeTheirSessionsOutOfTheTimeSections() throws {
        let agents = code(try appSource("Views/AgentsView.swift"))
        let listing = try slice(agents, from: "private static func folderListing(_ projectListing: SessionProjectListing, _ inputs: SessionListInputs) -> SessionFolderListing {",
                                to: "\n    }")
        XCTAssertTrue(listing.contains("SessionFolderGrouping.listing(inputs.shownSessions,"))
        XCTAssertTrue(listing.contains("folders: inputs.workspaceFolders,"),
                      "this workspace's folders, out of the owner's whole library")
        XCTAssertTrue(listing.contains("view: inputs.view,"))
        XCTAssertTrue(listing.contains("byTag: inputs.byTag,"),
                      "a tag filter or Group by Tag draws no folders: two groupings on one list")
        XCTAssertTrue(listing.contains("runnerOffline: inputs.runnerOffline)"),
                      "an offline Runner silences a folder row's spinner, as the workspace row's")
        let inputs = try slice(agents, from: "private var listInputs: SessionListInputs {", to: "\n    }")
        for part in ["sessions: agents.agentSessions,", "pages: agents.pages(listScope(view)), placements: agents.placements(listScope(view)),",
                     "tagFilter: tagFilter,", "folders: app.sessionFolders,",
                     "view: view, groupByTag: groupByTag,", "runnerOffline: agents.runnerIsOffline(agent.runnerId)"] {
            XCTAssertTrue(inputs.contains(part), "the grouping's inputs carry `\(part)`")
        }

        let sections = try slice(agents, from: "private static func timeSections(_ folderListing: SessionFolderListing, _ inputs: SessionListInputs) -> [SessionTimeSection] {",
                                 to: "\n    }")
        XCTAssertTrue(sections.contains("SessionTimeGrouping.sections(folderListing.sessions,"),
                      "the time sections are built from what the folders left")

        // The folder rows come before the time sections in the list itself, and the whole block is
        // where a folder is drawn at all — the tag-grouped and searching branches are above it.
        let list = try slice(agents, from: "List(selection: listSelection) {", to: ".orbitRevealSurface()")
        XCTAssertEqual(list.components(separatedBy: "groupedSections(folderListing: folderListing,").count - 1, 2,
                       "the iOS list (unless searching or by tag) and the Mac's draw the same sections")
        let body = try slice(agents, from: "@ViewBuilder private func groupedSections(", to: "\n    }\n")
        let order = try [
            XCTUnwrap(body.range(of: "ForEach(Array(folderListing.folders.enumerated())")?.lowerBound),
            XCTUnwrap(body.range(of: "ForEach(Array(timeSections.enumerated())")?.lowerBound),
        ]
        XCTAssertEqual(order, order.sorted(), "folders at the very top, the time sections under them")
        XCTAssertEqual(try branches(of: "SessionFolderGrouping.listing(inputs.shownSessions,", in: agents), [])
        XCTAssertEqual(try branches(of: "private func folderRow(_ row: SessionFolderRow)", in: agents), [])
        XCTAssertEqual(try branches(of: "@ViewBuilder private func groupedSections(", in: agents), [])
    }

    /// A folder row opens the folder's page through the model's one entry point, carrying the
    /// workspace and the scope of the list it was tapped in (§3.3).
    func testAFolderRowOpensThePageThroughTheModelsOneEntryPoint() throws {
        let agents = code(try appSource("Views/AgentsView.swift"))
        let row = try slice(agents, from: "private func folderRow(_ row: SessionFolderRow)", to: "\n    }")
        XCTAssertTrue(row.contains("Button { showFolderPage(row) } label: {"), "a click on the row opens the page")
        let page = try slice(agents, from: "private func showFolderPage(_ row: SessionFolderRow) {", to: "\n    }")
        XCTAssertTrue(page.contains("app.openFolder(SessionFolderAddress(folderID: row.folder.id, agentID: agent.id, view: view))"),
                      "one entry point for both shells, carrying the list's own scope")
        XCTAssertEqual(agents.components(separatedBy: "app.openFolder(").count - 1, 1)

        // And the model's entry point is a stack transition — the folder is a frame, not a flag.
        let app = code(try appSource("AppModel.swift"))
        let open = try slice(app, from: "func openFolder(_ address: SessionFolderAddress) {", to: "\n    }")
        XCTAssertTrue(open.contains("nav.enterFolder(address)"))
        let leave = try slice(app, from: "func leaveFolder(_ folderID: String? = nil) {", to: "\n    }")
        XCTAssertTrue(leave.contains("nav.leaveFolder(folderID)"))
    }

    /// On the Mac the triangle opens a folder in place, as on the web; Show all goes to the page. The rows
    /// are the ones ↑ / ↓ step through and the ones Complete moves on to.
    func testTheMacOpensAFolderInPlace() throws {
        let agents = code(try appSource("Views/AgentsView.swift"))
        XCTAssertEqual(try branches(of: "ForEach(folderBlock(folderListing.folders)) { folderBlockRow($0,", in: agents), ["os(macOS)"])
        XCTAssertTrue(agents.contains("onShowAll: { showFolderPage(item.folder) }"))
        let step = try slice(agents, from: "private func stepSession(", to: "\n    }")
        XCTAssertTrue(step.contains("open.flatMap { $0.shown.map(\\.id) } + KeyboardStepLogic.visibleSessionIDs("))
        let leave = try slice(agents, from: "private var leaveOrder: SessionLeaveOrder {", to: "\n    }")
        XCTAssertTrue(leave.contains("folders: open.map { sessionIDs($0.ordered.map(\\.id)) }"))
        let app = code(try appSource("AppModel.swift"))
        let opening = try slice(app, from: "private func folderForOpening(_ session: Session) -> SessionFolderAddress? {", to: "\n    }")
        XCTAssertTrue(opening.contains("if listShowsInOpenFolder(session) { return nil }"),
                      "a session whose folder is open in place keeps the list")
    }

    /// The row's long-press menu and the page's ⋯ offer the same two acts, wired to the one place
    /// they are presented from — the rename prompt and the delete confirmation (§3.4).
    func testTheRowsMenuAndThePagesMenuOfferTheSameTwoAsks() throws {
        let agents = code(try appSource("Views/AgentsView.swift"))
        let row = try slice(agents, from: "private func folderRow(_ row: SessionFolderRow)", to: "\n    }")
        let menu = try slice(row, from: ".contextMenu {", to: "\n        }")
        let order = try [
            XCTUnwrap(menu.range(of: "SessionFolderCopy.Words(l10n).rename")?.lowerBound),
            XCTUnwrap(menu.range(of: "SessionFolderCopy.Words(l10n).delete")?.lowerBound),
        ]
        XCTAssertEqual(order, order.sorted(), "Rename… then Delete Folder…")
        XCTAssertTrue(menu.contains("renamingFolder = row.folder"))
        XCTAssertTrue(menu.contains("deletingFolder = SessionFolderDeletion(folder: row.folder)"),
                      "the confirmation is given the folder alone — its body names no count")
        XCTAssertTrue(agents.contains(".sessionFolderManagement(renaming: $renamingFolder, deleting: $deletingFolder)"))

        // The page's ⋯ ends in the same two, and the same modifier presents them (`SessionFolderPage`).
        let page = code(try appSource("Views/SessionFolderPage.swift"))
        let pageMenu = try slice(page, from: "private var folderMenu: some View {", to: "\n    }")
        XCTAssertTrue(pageMenu.contains("folderActions"))
        let pageActions = try slice(page, from: "private var folderActions: some View {", to: "\n    }")
        XCTAssertTrue(pageActions.contains("SessionFolderCopy.Words(l10n).rename"))
        XCTAssertTrue(pageActions.contains("SessionFolderCopy.Words(l10n).delete"))
        XCTAssertTrue(pageMenu.contains("app.leaveFolder") == false)
        XCTAssertTrue(page.contains(".sessionFolderManagement(renaming: $renamingFolder, deleting: $deletingFolder)"))

        // The one modifier behind both: the rename prompt (the system's field), the confirmation
        // whose body promises the sessions go back to the list, and the failure alert.
        let management = try slice(page, from: "private struct SessionFolderManagement: ViewModifier {", to: "\n}\n")
        XCTAssertTrue(management.contains(".alert(SessionFolderCopy.Words(l10n).renameTitle, isPresented: renamingPresented)"))
        XCTAssertTrue(management.contains("TextField(SessionFolderCopy.Words(l10n).namePlaceholder, text: $draft)"))
        XCTAssertTrue(management.contains(".orbitConfirmation(deleteTitle, isPresented: deletingPresented)"))
        XCTAssertTrue(management.contains("Text(SessionFolderCopy.Words(l10n).deleteMessage)"))
        XCTAssertTrue(management.contains("Button(SessionFolderCopy.Words(l10n).deleteConfirm, role: .destructive) { delete() }"))
        XCTAssertTrue(management.contains("await app.renameSessionFolder(folder.id, to: name)"))
        XCTAssertTrue(management.contains("await app.deleteSessionFolder(deletion.folder.id)"))
        XCTAssertTrue(management.contains("SessionFolderCopy.Words(l10n).couldNotRename"))
        XCTAssertTrue(management.contains("SessionFolderCopy.Words(l10n).couldNotDelete"))
        XCTAssertTrue(management.contains("SessionMoveLogic.folderName(draft)"),
                      "a name of spaces alone is not saved, as it is not created")
    }

    /// The ≡ menu makes a folder in this workspace without moving a session into it (§3.4), and says
    /// why not, readably, when the name is one the workspace already has.
    func testTheListMenuMakesAFolderAndSaysWhyNotWhenRefused() throws {
        let agents = code(try appSource("Views/AgentsView.swift"))
        let menu = try slice(agents, from: "private func sessionOptionsMenu(includesScope: Bool)", to: "\n    }")
        let item = try slice(menu, from: "if view != .trash {", to: "\n            }")
        XCTAssertTrue(item.contains("Button { namingFolder = true }"))
        XCTAssertTrue(item.contains("Label(SessionFolderCopy.Words(l10n).newFolder, systemImage: \"folder.badge.plus\")"))
        XCTAssertTrue(agents.contains(".alert(SessionMoveCopy.Words(l10n).newFolderTitle, isPresented: $namingFolder)"),
                      "the system's own name prompt, as the Move panel's New Folder…")
        XCTAssertTrue(agents.contains("Text(SessionFolderCopy.Words(l10n).newFolderMessage)"))
        let create = try slice(agents, from: "private func createFolderFromMenu() {", to: "\n    }")
        XCTAssertTrue(create.contains("guard let name = SessionMoveLogic.folderName(newFolderDraft) else { return }"))
        XCTAssertTrue(create.contains("await app.createSessionFolder(named: name, in: agent)"))
        XCTAssertTrue(create.contains("newFolderFailure = refused"))
        XCTAssertTrue(agents.contains(".alert(SessionMoveCopy.Words(l10n).couldNotCreate, isPresented: newFolderFailed)"),
                      "a refused name — a 409 — is said in so many words")
    }

    // MARK: the page

    /// The page is the design's (§3.3, mock 02's middle phone): the folder's name over its
    /// workspace's, ⋯ and ✎ at the trailing edge, and — in a wide shell, whose column has no stack —
    /// a back button at the leading one. A phone's page keeps the system back button instead.
    func testThePageCarriesTheFoldersNameOverTheWorkspaces() throws {
        let page = code(try appSource("Views/SessionFolderPage.swift"))
        let title = try slice(page, from: "private var title: some View {", to: "\n    }")
        let order = try [
            XCTUnwrap(title.range(of: "Text(titleText)")?.lowerBound),
            XCTUnwrap(title.range(of: "Text(agent.name)")?.lowerBound),
        ]
        XCTAssertEqual(order, order.sorted(), "the folder's name, with the workspace's under it")
        XCTAssertTrue(title.contains(".foregroundStyle(.secondary)"), "in grey")
        XCTAssertTrue(page.contains("ToolbarItem(placement: .principal) { title }"))

        let back = try slice(page, from: "if rowNavigation == .selection {", to: "\n            }")
        XCTAssertTrue(back.contains("app.leaveFolder(address.folderID)"))
        XCTAssertTrue(back.contains("Label(l10n.t(OrbitL10n.Common.back), systemImage: \"chevron.backward\")"))
        XCTAssertTrue(page.contains("if rowNavigation == .selection {"), "only the wide shell gets one")

        XCTAssertTrue(page.contains("ToolbarItem(placement: actionPlacement) { folderMenu }"))
        let newSession = try slice(page, from: "app.startComposingSession(inFolder:", to: ")")
        XCTAssertTrue(newSession.contains("address.folderID, of: address.agentID"),
                      "the ✎ composes for the folder's own workspace")

        // The page's list is the list outside: Pinned then the recency sections, the same rows.
        XCTAssertTrue(page.contains("SessionTimeGrouping.sections(sessions, pinnedFirst: inputs.view.isDrawnAsOpen && inputs.tagFilter == nil,"))
        XCTAssertTrue(page.contains("SessionFolderGrouping.sessions(inputs.shownSessions, inFolder: inputs.folderID ?? \"\","))
    }

    /// The folder page's ⋯ is the workspace list's ≡ menu (docs/mocks/ios-folder-page-scope, option A,
    /// owner 2026-12-03): the view first, then the tag filter and grouping, then the folder's own two.
    /// Trash leaves for the workspace's Trash, and a page outside Open says so under its title.
    func testThePageCarriesTheListsMenu() throws {
        let page = code(try appSource("Views/SessionFolderPage.swift"))
        let menu = try slice(page, from: "private var folderMenu: some View {", to: "\n    }")
        let order = try [
            XCTUnwrap(menu.range(of: "ForEach(SessionView.pickerCases) { v in\n                    Button { pick(v) }")?.lowerBound),
            XCTUnwrap(menu.range(of: "tagMenu")?.lowerBound),
            XCTUnwrap(menu.range(of: "folderActions")?.lowerBound),
        ]
        XCTAssertEqual(order, order.sorted(), "view, then tags, then Rename… / Delete Folder…")
        XCTAssertTrue(menu.contains("for option in SessionView.pickerCases") && menu.contains("pick(option)"),
                      "the Mac: an inline view picker in OrbitMenu, as its list head's view menu")
        XCTAssertTrue(menu.contains("\"line.3.horizontal.decrease.circle.fill\" : \"line.3.horizontal.decrease\""),
                      "the list's ≡ glyph, not ⋯")
        XCTAssertFalse(menu.contains("ellipsis.circle"))
        XCTAssertTrue(menu.contains("Text(SessionFolderCopy.Words(l10n).trashLeaves)"))
        let pick = try slice(page, from: "private func pick(_ next: SessionView) {", to: "\n    }")
        XCTAssertTrue(pick.contains("app.setSessionListView(next, for: address.agentID)"))
        XCTAssertTrue(pick.contains("if next == .trash { app.leaveFolder(address.folderID) }"))
        let tags = try slice(page, from: "private var tagMenu: some View {", to: "\n    }")
        XCTAssertTrue(tags.contains("Label(l10n.t(OrbitL10n.Sessions.listFilterByTag), systemImage: \"tag\")"))
        XCTAssertTrue(tags.contains("Text(l10n.t(OrbitL10n.Sessions.listGroupByTag))"))
        XCTAssertTrue(page.contains("ForEach(SessionTagGrouping.sections(sessions)) { section in"))
        XCTAssertTrue(page.contains("ToolbarItem(placement: actionPlacement) { folderMenu }"))
        let title = try slice(page, from: "private var title: some View {", to: "\n    }")
        XCTAssertTrue(title.contains("if view != .open {\n                        Text(\"· \\(view.localizedTitle(l10n))\")"))
        XCTAssertEqual(SessionFolderCopy.trashLeaves, "Opens the workspace’s Trash")
    }

    /// Open / Completed is one choice for a workspace's list and its folders' pages (board Q2, web's
    /// rule), held by the app because a wide shell takes the list down while a folder has its column.
    /// The tag filter stays the page's own, dropped on Back.
    func testTheViewIsSharedWithTheList() throws {
        let page = code(try appSource("Views/SessionFolderPage.swift"))
        let agents = code(try appSource("Views/AgentsView.swift"))
        let app = code(try appSource("AppModel.swift"))
        XCTAssertTrue(app.contains("private(set) var sessionListScope: (workspaceID: String, view: SessionView)?"))
        XCTAssertTrue(app.contains("func sessionListView(for workspaceID: String) -> SessionView {"))
        XCTAssertTrue(app.contains("func setSessionListView(_ view: SessionView, for workspaceID: String) {"))
        // A covered list draws the view it held (`AgentsStackWiringTests`); a showing one reads the app's.
        XCTAssertTrue(agents.contains("if let covered { return covered.view }\n            #endif\n            return app.sessionListView(for: agent.id)\n        }\n        nonmutating set { app.setSessionListView(newValue, for: agent.id) }"))
        XCTAssertFalse(agents.contains("@State private var view: SessionView"))
        XCTAssertTrue(page.contains("if let covered { return covered.view }\n        #endif\n        return seededView ? app.sessionListView(for: address.agentID) : address.view"))
        XCTAssertTrue(page.contains("app.setSessionListView(address.view, for: address.agentID)"),
                      "the view the page was opened in becomes the list's")
        XCTAssertTrue(page.contains("@State private var tagFilter: String?"))
        XCTAssertTrue(page.contains("tagFilter: tagFilter, folderID: address.folderID,"))
        XCTAssertTrue(page.contains(".task(id: listScope(view).source) {"), "a new view reloads")
        XCTAssertTrue(page.contains("await app.agents?.loadSessions(listScope(view))"))
        XCTAssertFalse(page.contains("address.view ==") || page.contains("view: address.view"),
                       "nothing reads the opening view but `view` and the seed")
        // The phone's list names a view other than Open under the workspace's name (board Q3).
        XCTAssertTrue(agents.contains("scope: view,"))
        let identity = code(try appSource("Views/AgentIdentity.swift"))
        XCTAssertTrue(identity.contains("} else if scope != .open {\n                Text(scope.localizedTitle(l10n))"))
    }

    /// The page's rows are the workspace list's rows: the one entry builder draws both, and the
    /// shared shell wraps both kinds, offering the same actions — so a swipe or a long press there
    /// does what it does outside (§3.3).
    func testThePagesRowsAreTheListsRows() throws {
        let agents = code(try appSource("Views/AgentsView.swift"))
        let page = code(try appSource("Views/SessionFolderPage.swift"))
        for part in ["SessionListEntryRow(",
                     "view: view, agentID: agent.id",
                     "onTag: { taggingSession = $0 }",
                     "onShare: { sharingSession = $0 }",
                     "onMove: { movingSession = $0 }"] {
            XCTAssertTrue(agents.contains(part), "the list's rows carry `\(part)`")
        }
        for part in ["SessionListEntryRow(",
                     "view: view, agentID: address.agentID",
                     "onTag: { taggingSession = $0 }",
                     "onShare: { sharingSession = $0 }",
                     "onMove: { movingSession = $0 }"] {
            XCTAssertTrue(page.contains(part), "and so do the page's")
        }
        // What the builder draws a plain row through does not drift either.
        let session = code(try appSource("Views/SessionRowActions.swift"))
        for part in ["AgentSessionRow(session: session, deleted: isTrash, projectMark: projectMark)",
                     "SessionListRow(",
                     "onOpen: onOpen",
                     "leading: leadingActions, trailing: trailingActions",
                     "SessionRowMenu(sessionID: session.id, isCompleted: isCompleted, isTrash: isTrash) { menu }"] {
            XCTAssertTrue(session.contains(part), "the shared session row draws `\(part)`")
        }
        let shell = code(try appSource("Views/SessionListRow.swift"))
        XCTAssertTrue(shell.contains("app.openSessionRow(subject)"), "the compact row presses through the model")
        XCTAssertTrue(shell.contains(".tag(subject.id)"), "and the three-column row is tag-driven")
    }

    /// The draft a folder's ✎ opens carries the folder, all the way into the create request: frame →
    /// `NewSessionView` → the registry's draft → the console → `CreateSessionRequest.folderId`.
    func testTheNewSessionsFolderIdRidesFromTheFrameIntoTheCreateRequest() throws {
        let app = code(try appSource("AppModel.swift"))
        let composing = try slice(app, from: "var composingFolderID: String? {", to: "\n    }")
        XCTAssertTrue(composing.contains("if case .compose(_, let folderID) = nav.path.last { return folderID }"))

        let page = code(try appSource("Views/SessionFolderPage.swift"))
        XCTAssertTrue(page.contains("app.startComposingSession(inFolder: address.folderID, of: address.agentID)"))

        let detail = code(try appSource("Views/AgentsView.swift"))
        let draft = try slice(detail, from: "NewSessionView(agent: agent, registry: registry,", to: "folderID: draftFolderID))")
        XCTAssertTrue(draft.contains("folderID: draftFolderID,"))
        XCTAssertTrue(draft.contains(".id(newSessionDraftIdentity(agent, folderID: draftFolderID))"),
                      "the folder is part of the draft's identity")
        // The draft's folder is its frame's; the iPad's frameless draft beside a folder's page takes
        // that page's (`AgentsStackWiringTests`).
        let draftFolder = try slice(detail, from: "private var draftFolderID: String? {", to: "\n    }")
        XCTAssertTrue(draftFolder.contains("return app.composingFolderID"))

        let compact = code(try appSource("Views/CompactShell.swift"))
        let composePage = try slice(compact, from: "NewSessionView(agent: agent, registry: registry,", to: "model.openCreatedAgentSession(session)")
        XCTAssertTrue(composePage.contains("folderID: folderID"),
                      "the phone's page reads the frame it is showing")

        let newSession = try slice(detail, from: "init(agent: Agent, registry: ConsoleRegistry, defaultModel: String,",
                                   to: "var body: some View {")
        XCTAssertTrue(newSession.contains("folderID: folderID,"))

        let registry = code(try appSource("ConsoleRegistry.swift"))
        XCTAssertTrue(registry.contains("folderID: folderID,"), "the registry passes it to the draft console")
        let model = code(try appSource("ConsoleModel.swift"))
        XCTAssertTrue(model.contains("self.draftFolderID = folderID"))
        XCTAssertTrue(model.contains("folderId: draftFolderID,"),
                      "and the create request files the new session there")
        let request = try slice(model, from: "private func createDraftSession() async {", to: "onSessionCreated?(session)")
        XCTAssertTrue(request.contains("folderId: draftFolderID"))
    }

    // MARK: the end of the list

    /// Both lists read their next page when their last row comes on screen, as the web's do (the owner,
    /// 2026-12-20): nothing to press, and nothing to reach while searching.
    func testTheEndOfTheListReadsTheNextPage() throws {
        let agents = code(try appSource("Views/AgentsView.swift"))
        let page = code(try appSource("Views/SessionFolderPage.swift"))

        // The folder page (iOS), and the workspace's list, which is the Mac's folder page too.
        let panes = try slice(agents, from: "List(selection: listSelection) {", to: ".orbitRevealSurface()")
        XCTAssertTrue(panes.contains("if !isSearching, let listEnd {\n                SessionListEndRow(agents: agents, end: listEnd).id(listEnd)"))
        XCTAssertEqual(try branches(of: "SessionListEndRow(agents: agents, end: listEnd)", in: agents), [])
        let folder = try slice(page, from: "return List(selection: folderSelection(projectRows: projectRows)) {", to: ".listStyle(.plain)")
        XCTAssertTrue(folder.contains("if !isSearching, let listEnd, let agents = app.agents {\n                SessionListEndRow(agents: agents, end: listEnd).id(listEnd)"))
        XCTAssertEqual(try branches(of: "SessionListEndRow(agents: agents, end: listEnd)", in: page), [])
        XCTAssertTrue(agents.contains("return agents.listEnd(listScope(view))"))
        XCTAssertTrue(page.contains("return app.agents?.listEnd(listScope(view))"))
        XCTAssertTrue(agents.contains("SessionListScope(agentID: agent.id, view: view, folderID: folder?.folderID,"),
                      "in a folder on the Mac, the folder's own pages")

        let row = try slice(agents, from: "struct SessionListEndRow: View {", to: "\n}\n")
        XCTAssertTrue(row.contains(".onAppear { Task { await agents.loadNextPage(end.scope) } }"))
        XCTAssertTrue(row.contains("if agents.isLoadingMore(end.scope) { ProgressView()"), "a spinner only while a page loads")

        for source in [agents, page] {
            XCTAssertFalse(source.contains("SessionListShowMoreRow"))
            XCTAssertFalse(source.contains("\"Show more\""))
        }
    }

    // MARK: the two shells, and the folder that goes away

    /// A phone pushes the page on the Agents stack (system back and edge swipe come with it); a wide
    /// shell swaps its session column's list for it, with the page's own back button (§3.3).
    func testTheTwoShellsShowThePageTheirOwnWay() throws {
        let compact = code(try appSource("Views/CompactShell.swift"))
        let frames = try slice(compact, from: "case .compose(let agentID, let folderID):", to: "default:")
        XCTAssertTrue(frames.contains("case .folder(let address):       SessionFolderPage(address: address)"),
                      "the phone's folder page is a frame of the Agents stack")

        let agents = code(try appSource("Views/AgentsView.swift"))
        // Only the wide column (`.selection`) swaps: the phone's folder frame is at the bottom of
        // its stack too, and a root that swapped its list for a hidden copy of the pushed page
        // came back from Back rebuilt, scrolled to the top.
        let column = try slice(agents, from: "if let address = app.folderColumn, rowNavigation == .selection {", to: "} else {")
        XCTAssertTrue(column.contains("SessionFolderPage(address: address, rowNavigation: rowNavigation, searchQuery: $searchQuery)"))
        XCTAssertEqual(try branches(of: "if let address = app.folderColumn, rowNavigation == .selection {", in: agents), ["os(iOS)"])
        // The Mac keeps folders inside `AgentPanes` (`workspaceList`) so the workspace list and its
        // folders share one list, header chrome, New session button, search button and multi-select,
        // while a project's sessions page stands in the right-hand column beside the conversation.
        let macColumn = try slice(agents, from: "            #else\n            workspaceList",
                                  to: "            #endif")
        XCTAssertFalse(macColumn.contains("SessionFolderPage("),
                       "macOS folders stay inside AgentPanes rather than swapping in SessionFolderPage")
        XCTAssertFalse(macColumn.contains("SessionProjectPage("),
                       "macOS project sessions stand in the right-hand column, not the middle list")
        XCTAssertTrue(macColumn.contains("workspaceList"))
        let workspaceList = try slice(agents, from: "@ViewBuilder private var workspaceList: some View {", to: "\n    }")
        XCTAssertTrue(workspaceList.contains("AgentPanes(agents: agents"), "the column's own list is still what is under it")
        XCTAssertTrue(workspaceList.contains("app.folderColumn?.agentID ?? app.selectedAgentID"),
                      "a folder column resolves its own workspace")

        let macHeader = try slice(agents, from: "private var macListHeader: some View {", to: "private var scopeMenu: some View {")
        XCTAssertTrue(macHeader.contains("if let folder {\n                macFolderHead(folder, leadingPadding: OrbitTokens.Space.sessionColGutter)"),
                      "the unified Mac header swaps only its top row for a folder")
        XCTAssertTrue(macHeader.contains("app.startComposingSession(inFolder: folder.folderID, of: agent.id)"),
                      "the shared New session button files into the open folder on macOS")
        XCTAssertTrue(macHeader.contains("app.leaveFolder(folder.folderID)"),
                      "the folder head carries its own back button inside the column")
        XCTAssertTrue(macHeader.contains("SessionFolderCopy.Words(l10n).rename") && macHeader.contains("SessionFolderCopy.Words(l10n).delete"),
                      "the folder head carries Rename… and Delete Folder…")
        XCTAssertTrue(macHeader.contains("head.sessionFolderDropTarget(folderID: nil, workspaceID: agent.id, drag: drag, app: app)"),
                      "dropping a dragged row on the Mac folder head moves it out of the folder")
        let viewSel = try slice(agents, from: "private var viewSelection: Binding<SessionView> {", to: "\n    }")
        XCTAssertTrue(viewSel.contains("if next == .trash, let folder { app.leaveFolder(folder.folderID) }"),
                      "Trash has no folders, so picking it leaves the folder on macOS too")

        let main = code(try appSource("Views/MainView.swift"))
        let pageHeader = try slice(main, from: "private var title: String? {", to: "\n    }")
        XCTAssertTrue(pageHeader.contains("case .agents:\n            return nil"),
                      "MacPageHeader stays out of the way for workspace lists, folders and right-hand project columns")

        let app = code(try appSource("AppModel.swift"))
        let composeFolder = try slice(app, from: "private func activeComposeFolder(for agentID: String) -> SessionFolderAddress? {",
                                      to: "\n    }")
        XCTAssertTrue(composeFolder.contains("selectedSection == .agents, projectSessionsColumn == nil,"))
        XCTAssertTrue(composeFolder.contains("let folder = folderColumn, folder.agentID == agentID"))
    }

    /// A folder deleted under its page takes the page with it (§3.3) — whether the delete was this
    /// device's or another one's, and only for the folder that is actually open.
    func testAFolderDeletedUnderThePageTakesThePageWithIt() throws {
        let app = code(try appSource("AppModel.swift"))
        let delete = try slice(app, from: "func deleteSessionFolder(_ id: String) async -> String? {", to: "\n    }\n")
        let order = try [
            XCTUnwrap(delete.range(of: "try await api.deleteSessionFolder(id)")?.lowerBound),
            XCTUnwrap(delete.range(of: "sessionFolders.removeAll { $0.id == id }")?.lowerBound),
            XCTUnwrap(delete.range(of: "nav.leaveFolder(id)")?.lowerBound),
        ]
        XCTAssertEqual(order, order.sorted(), "the folder goes from the library, and the page comes down")

        let load = try slice(app, from: "func loadSessionFolders() async {", to: "\n    }")
        XCTAssertTrue(load.contains("guard let folders = try? await api.listSessionFolders() else { return }"),
                      "only an answer that landed can say a folder is gone")
        XCTAssertTrue(load.contains("if let open = nav.folderPage ?? nav.folderColumn,"),
                      "the page on a phone, or the list's page in a wide shell")
        XCTAssertTrue(load.contains("nav.leaveFolder(open.folderID)"))

        // Renaming keeps the folder where it is: the library entry is replaced in place.
        let rename = try slice(app, from: "func renameSessionFolder(_ id: String, to name: String) async -> String? {",
                               to: "\n    }\n")
        XCTAssertTrue(rename.contains("sessionFolders[index] = renamed"))
        XCTAssertTrue(rename.contains("SessionFolderCopy.renameFailure(error, name: name, workspace: workspace, l10n: l10n)"))
    }

    /// The layer is every platform's: the page, the rows' menu modifier and the model's folder page /
    /// rename / delete / create entries compile for the Mac as for iOS (the Mac's list draws folders
    /// as web's does), Move and New Folder… included. Only the swipes stay iOS's.
    func testTheFoldersLayerIsCompiledForEveryPlatform() throws {
        let page = try appSource("Views/SessionFolderPage.swift")
        for part in ["struct SessionFolderPage: View", "struct SessionFolderRowView: View",
                     "private struct SessionFolderManagement: ViewModifier"] {
            XCTAssertEqual(try branches(of: part, in: page), [], "`\(part)` is every platform's")
        }
        XCTAssertEqual(try branches(of: "SessionMoveSheet(session: s,", in: page), [],
                       "the Mac's folder page moves its rows too")
        XCTAssertEqual(try branches(of: ".rowSwipeList(rowSwipe)", in: page), ["os(iOS)"])

        let agents = code(try appSource("Views/AgentsView.swift"))
        for part in ["@State private var renamingFolder: SessionFolder?",
                     "@State private var deletingFolder: SessionFolderDeletion?",
                     "@AppStorage(\"sessionList.pinnedCollapsed\") private var pinnedCollapsed = false",
                     "@AppStorage(\"sessionList.needsYouCollapsed\") private var needsYouCollapsed = false",
                     "private func foldSectionHeader(_ title: String, folded: Binding<Bool>) -> some View",
                     "@State private var namingFolder = false", "private func createFolderFromMenu() {"] {
            XCTAssertEqual(try branches(of: part, in: agents), [], "`\(part)` is every platform's")
        }
        // The Mac's scope menu mirrors web's `.session-scope-menu` / `.session-scope-popup`:
        // All / Open / Completed / Trash, Filter by Tag / Group by Tag, and New Folder… where folders show.
        XCTAssertEqual(try branches(of: "private var scopeMenu: some View {", in: agents), ["os(macOS)"])
        let macMenu = try slice(agents, from: "private var scopeMenu: some View {", to: "#endif")
        XCTAssertTrue(macMenu.contains("if folder == nil, listShowsFolders {"),
                      "New Folder… appears only at the workspace root where folders show (not in Trash or tag filters)")
        XCTAssertTrue(macMenu.contains("OrbitMenuAction(SessionFolderCopy.Words(l10n).newFolder) {\n                        namingFolder = true"),
                      "New Folder… sits flush with the other scope menu labels, matching web")
        XCTAssertTrue(macMenu.contains("OrbitL10n.Sessions.listFilterByTag") && macMenu.contains("OrbitL10n.Sessions.listGroupByTag"),
                      "tag filter and grouping live in the macOS scope menu, matching web")
        XCTAssertFalse(macMenu.contains("\"Workspace Settings…\""),
                       "Workspace Settings stays on the sidebar context menu rather than the scope menu, matching web")
        XCTAssertFalse(agents.contains("ForEach(agents.agentSessions) { s in"),
                       "the Mac's flat list is gone: it draws the folder rows and sections")

        let app = code(try appSource("AppModel.swift"))
        for part in ["func openFolder(_ address: SessionFolderAddress)",
                     "func leaveFolder(_ folderID: String? = nil)",
                     "func renameSessionFolder(_ id: String, to name: String)",
                     "func deleteSessionFolder(_ id: String) async -> String?",
                     "func createSessionFolder(named name: String, in workspace: Agent) async -> String?",
                     "var folderPage: SessionFolderAddress? { nav.folderPage }",
                     "var folderColumn: SessionFolderAddress? { nav.folderColumn }"] {
            XCTAssertEqual(try branches(of: part, in: app), [], "`\(part)` is every platform's")
        }
    }

    // MARK: a filed session opened by its id (owner demand, 2026-11-24)

    /// A session opened by its id from outside its list — a route (link, notification, search) —
    /// opens the list on its folder's page, where its row is. One function decides:
    /// `folderForOpening`, over the folder library, the list's own folder mode and a folder
    /// already showing; an unlisted session's detail settles it afterwards, under the path guard.
    func testASessionOpenedByItsIDOpensItsFoldersPage() throws {
        let app = code(try appSource("AppModel.swift"))

        let helper = try slice(app, from: "private func folderForOpening(_ session: Session) -> SessionFolderAddress? {",
                               to: "\n    }")
        XCTAssertTrue(helper.contains("guard folderShownForSessionID != key else { return nil }"),
                      "once per open: the same open is not pulled back into its folder")
        XCTAssertTrue(helper.contains("SessionFolderAddress.forOpening(session, folders: sessionFolders,"))
        XCTAssertTrue(helper.contains("listShowsFolders: sessionListShowsFolders,"))
        XCTAssertTrue(helper.contains("alreadyShowing: nav.folderColumn != nil)"),
                      "a folder already showing is kept, not moved")

        let open = try slice(app, from: "private func openSession(_ id: String) {",
                             to: "\n    }")
        XCTAssertTrue(open.contains("beginOpen(id)"))
        XCTAssertTrue(open.contains("let folder = folderForOpening(id)"),
                      "an ordinary route no longer passes no folder")
        XCTAssertTrue(open.contains("refreshUnlistedSession(id, adoptingAgent: true, opening: true)"))

        let refresh = try slice(app, from: "private func refreshUnlistedSession(_ id: String, adoptingAgent: Bool, opening: Bool = false) {",
                                to: "\n    }\n")
        XCTAssertTrue(refresh.contains("guard opening, self.nav.path == openingPath else { return }"),
                      "the detail's folder step keeps the navigation made while it loaded")
        XCTAssertTrue(refresh.contains("if let folder = self.folderForOpening(resolved) {"))
        XCTAssertTrue(refresh.contains("self.nav.path = [.folder(folder)] + openingPath.suffix(1)"))
    }

    /// A link inside a conversation is a push over that conversation even when the session it opens
    /// is filed: on a phone Back must return to the conversation it came from, never to a folder's
    /// page that replaced it.
    func testAConversationLinkKeepsTheConversationBeneathEvenWhenFiled() throws {
        let app = code(try appSource("AppModel.swift"))
        let push = try slice(app, from: "func pushConsole(_ id: String) {", to: "\n    }")
        XCTAssertTrue(push.contains("push(.console(sessionID: id, origin: .conversation))"),
                      "the conversation goes on top of the one it was linked from")
        XCTAssertFalse(push.contains("folderForOpening"), "no folder page replaces the conversation beneath")
        XCTAssertFalse(push.contains("opening: true"), "and its refresh is not an open's")
    }

    /// A console opened over a phone's folder page goes *over* it, so Back returns to the folder and
    /// the reader is not moved off the page they were on.
    func testAConsoleOpenedOverAPhonesFolderPageGoesOverIt() throws {
        let app = code(try appSource("AppModel.swift"))
        let show = try slice(app, from: "private func show(_ node: NavNode, agent agentID: String? = nil, folder: SessionFolderAddress? = nil) {",
                             to: "\n    }")
        XCTAssertTrue(show.contains("} else if case .console = node, nav.folderPage != nil {"))
        XCTAssertTrue(show.contains("push(node)"))
    }

    /// The list says whether it is drawing folder rows — its scope, tag filter, Group by Tag and
    /// search — so the model can tell whether a folder's page is a page this list shows.
    func testTheListWritesBackWhetherItDrawsFolderRows() throws {
        let agents = code(try appSource("Views/AgentsView.swift"))
        let mode = try slice(agents, from: "private var listShowsFolders: Bool {", to: "\n    }")
        XCTAssertTrue(mode.contains("!isSearching && SessionFolderGrouping.listShowsFolders(view: view, byTag: tagFilter != nil || groupByTag)"))
        XCTAssertTrue(agents.contains(".onChange(of: listShowsFolders, initial: true) { _, shows in app.sessionListShowsFolders = shows }"))

        let app = code(try appSource("AppModel.swift"))
        XCTAssertTrue(app.contains("var sessionListShowsFolders = true"))
    }

    /// Folder rows on iOS support swipe-right (Pin/Unpin with in-place full-swipe, then New Session)
    /// and swipe-left (Rename, then Delete outermost with no full-swipe), using Option C's shared
    /// `circleSwipeActions` on iOS 26 compact width and native `.swipeActions` elsewhere.
    func testFolderRowsSupportSwipeRightAndSwipeLeftOnIOS() throws {
        let agents = code(try appSource("Views/AgentsView.swift"))
        let swipeable = try slice(agents, from: "private func folderSwipeable<Row: View>(_ row: SessionFolderRow, content: Row) -> some View {",
                                  to: "\n    }")
        XCTAssertEqual(try branches(of: ".circleSwipeActions(id: \"folder:\\(row.folder.id)\"", in: agents), ["os(iOS)"])
        XCTAssertTrue(swipeable.contains("SessionFolderCopy.Words(l10n).pin"))
        XCTAssertTrue(swipeable.contains("SessionFolderCopy.Words(l10n).unpin"))
        XCTAssertTrue(swipeable.contains("SessionFolderCopy.Words(l10n).newSessionSwipe"))
        XCTAssertTrue(swipeable.contains("SessionFolderCopy.Words(l10n).renameSwipe"))
        XCTAssertTrue(swipeable.contains("systemImage: \"pencil.line\", tint: .indigo"),
                      "a bare pencil is a thin sliver in the 47pt circle beside the filled trash")
        XCTAssertTrue(swipeable.contains("SessionFolderCopy.Words(l10n).deleteSwipe"))
        XCTAssertTrue(swipeable.contains("leadingFullSwipe: true, fullSwipeRemovesRow: false"))
        XCTAssertTrue(swipeable.contains(".swipeActions(edge: .trailing, allowsFullSwipe: false)"))

        let row = try slice(agents, from: "private func folderRow(_ row: SessionFolderRow)", to: "\n    }")
        XCTAssertTrue(row.contains("return folderSwipeable(row, content: content)"))
        let menu = try slice(row, from: ".contextMenu {", to: "\n        }")
        XCTAssertTrue(menu.contains("SessionFolderCopy.Words(l10n).newSession"))
        XCTAssertTrue(menu.contains("SessionFolderCopy.Words(l10n).pin"))
        XCTAssertTrue(menu.contains("SessionFolderCopy.Words(l10n).unpin"))
    }
}
