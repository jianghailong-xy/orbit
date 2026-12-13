import Foundation
import XCTest

/// SwiftUI doesn't exist on Linux, so nothing here compiles the app shells. These hold the Agents
/// section's navigation to the source it now *is*: **the section's stack in `NavState` is the only
/// copy**. The compact shell binds a `NavigationStack(path:)` to that stack and every row carries its
/// own destination value; the three-column shells keep their `List(selection:)`, but it is a
/// projection onto the same stack, so selecting swaps the page the detail pane shows.
///
/// This is the invariant the dead row came from. While a flat `selectedAgentSessionID` sat beside the
/// stack, a selection could outlive its push: the row drew as selected, the console it named was
/// never pushed, and tapping it wrote back the id the binding already held — which SwiftUI reads as
/// no change, so the row could not be opened until the selection moved elsewhere. Each check reads
/// the slice of the file it is about, so a match somewhere else can't pass it.
final class AgentsStackWiringTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String {
            "\(path) wasn't found above this test. If it moved, point this check at its new home — "
                + "don't delete the check."
        }
    }

    /// Found by walking up from this file; never a skip, so the check can't go quiet when a file moves.
    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: relative)
    }

    private func appSource(_ relative: String) throws -> String {
        try source("src/macos/OrbitApp/Sources/OrbitApp/\(relative)")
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

    /// The compact Agents section is a `NavigationStack` whose path IS the section's stack, and its
    /// rows push their own destinations onto it. The collapsed `NavigationSplitView` it replaced is
    /// gone from this case, and with it the last `isPresented` push on the Agents stack — the second
    /// navigation mechanism the compose race needed two of.
    func testTheCompactAgentsSectionIsAStackBoundToTheSectionsStack() throws {
        let agents = code(try slice(try appSource("Views/CompactShell.swift"),
                                    from: "case .agents:", to: "// RUNNERS"))
        XCTAssertTrue(agents.contains("NavigationStack(path: $model.nav.path)"),
                      "the stack SwiftUI moves is the one NavState keeps for this section")
        XCTAssertTrue(agents.contains("AgentContentColumn(rowNavigation: .push)"),
                      "and the column's rows are the shape that pushes")
        XCTAssertTrue(agents.contains("navigationDestination(for: NavNode.self)"),
                      "each frame type renders one page, keyed by the value that was pushed")
        XCTAssertFalse(agents.contains("NavigationSplitView"),
                       "a collapsed split cannot push a value: it only ever had a selection")
        XCTAssertFalse(agents.contains("navigationDestination(isPresented:"),
                       "no boolean push left on the Agents stack")
    }

    /// A surface this stack keeps mounted under another is not on screen then, so its rows' animated
    /// cues — one 30Hz `TimelineView` per running row — are held back until it is the surface
    /// showing again. Three surfaces get covered, and the shell answers for all three: the list at
    /// the root (nothing pushed — `sectionAtRoot`), a page of its own (only while it is the top of
    /// the stack: a conversation pushed over a project's or a folder's sessions covers it), and both
    /// of them again under Settings' sheet. Every answer is read by the two glyphs themselves, so
    /// every row that draws one — a session's, a project's, a folder's — follows without threading a
    /// flag through each. The drawer's cues are held back the same way by its own `live:`.
    func testTheCoveredListHoldsItsAnimatedRowCuesBack() throws {
        let agents = code(try slice(try appSource("Views/CompactShell.swift"),
                                    from: "case .agents:", to: "// RUNNERS"))
        XCTAssertTrue(agents.contains(".environment(\\.liveRowCues, model.sectionAtRoot && !model.settingsPresented)"),
                      "nothing pushed and no sheet is exactly when the list is the page showing")
        XCTAssertTrue(agents.contains("AgentsStackPage(node: node)"),
                      "a pushed page goes through the wrapper that asks whether it is the top")
        let page = code(try slice(try appSource("Views/CompactShell.swift"),
                                  from: "private struct AgentsStackPage<Content: View>: View {", to: "\n}\n"))
        XCTAssertTrue(page.contains(
            "content.environment(\\.liveRowCues, model.nav.path.last == node && !model.settingsPresented)"),
                      "the top of the stack is the page showing; Settings' sheet covers it too")

        let views = code(try appSource("Views/AgentsView.swift"))
        let spinner = try slice(views, from: "struct SpinnerGlyph: View {", to: "\n}\n")
        XCTAssertTrue(spinner.contains("@Environment(\\.liveRowCues) private var liveRowCues"),
                      "the spinner reads the switch itself, so every row that draws one is covered")
        XCTAssertTrue(spinner.contains("if liveRowCues {"),
                      "a covered row draws the arc still, with no display link behind it")
        let breathing = try slice(views, from: "struct BreathingGlyph: View {", to: "\n}\n")
        XCTAssertTrue(breathing.contains("@Environment(\\.liveRowCues) private var liveRowCues"),
                      "and so does the breathing glyph")
        XCTAssertTrue(breathing.contains("if reduceMotion || !liveRowCues {"),
                      "still, like reduced motion already drew it")
    }

    /// A covered list holds more than its cues. Its body would otherwise go on reading the session
    /// models under the pushed page, and every session event would regroup and re-diff a list nobody
    /// can see. The workspace's list and a folder's page both read the same switch, draw what they
    /// held while it is off, and thaw as soon as they come on screen again: `onAppear` covers the
    /// interactive swipe back, which shows the list before the stack pops. The Mac never holds,
    /// because its `liveRowCues` follows the window.
    func testACoveredListReadsNoModelsAndThawsWhenShown() throws {
        let panes = code(try slice(try appSource("Views/AgentsView.swift"),
                                   from: "struct AgentPanes: View {", to: "struct TitledListSection<"))
        let folder = code(try slice(try appSource("Views/SessionFolderPage.swift"),
                                    from: "struct SessionFolderPage: View {",
                                    to: "private struct SessionFolderManagement: ViewModifier {"))
        for (name, view) in [("AgentPanes", panes), ("SessionFolderPage", folder)] {
            XCTAssertTrue(view.contains("private var listShowing: Bool { liveRowCues || uncovering }"),
                          "\(name): showing is the stack's switch, or a swipe back already showing it")
            XCTAssertTrue(view.contains("private var listShowing: Bool { true }"),
                          "\(name): the Mac never holds")
            XCTAssertTrue(view.contains("listingMemo.value(for: listInputs, showing: listShowing, compute: Self.grouping)"),
                          "\(name): the grouping is held while covered")
            XCTAssertTrue(view.contains("let _ = heldReadings.value(showing: listShowing) { freshReadings }"),
                          "\(name): the body's other model reads are held with it")
            XCTAssertTrue(view.contains("private var covered: Readings? { listShowing ? nil : heldReadings.current }"),
                          "\(name): a covered body reads the held readings")
            XCTAssertTrue(view.contains(".onAppear { if !liveRowCues { uncovering = true } }"),
                          "\(name): a swipe back thaws the list as it comes on screen")
            XCTAssertTrue(view.contains(".onDisappear { uncovering = false }"),
                          "\(name): an abandoned swipe covers it again")
            XCTAssertTrue(view.contains(".onChange(of: liveRowCues) { _, _ in uncovering = false }"),
                          "\(name): the stack moving starts over from the switch")
        }
    }

    /// One row, two containers. The row view is built once — what differs is who moves the screen:
    /// the three-column `List`'s selection, or the compact row's own destination value. Neither
    /// shape draws a highlight it cannot open, because both read the same stack. The wrapper is the
    /// shared shell (`Views/SessionListRow.swift`), which every row kind goes through.
    func testOneRowInTwoContainersAndOnlyTheCompactOnePushes() throws {
        let shellSource = try appSource("Views/SessionListRow.swift")
        let row = code(try slice(shellSource, from: "    @ViewBuilder private var wrapped: some View {",
                                 to: "    private var label: some View {"))
        let selectionBranch = try XCTUnwrap(row.range(of: "case .selection:"))
        let pushBranch = try XCTUnwrap(row.range(of: "case .push:"), "the compact branch")
        let tag = try XCTUnwrap(row.range(of: ".tag(subject.id)"), "the three-column row stays tag-driven")
        let pushed = try XCTUnwrap(
            row.range(of: "app.openSessionRow(subject)"),
            "the compact row carries its destination")
        XCTAssertLessThan(tag.lowerBound, pushBranch.lowerBound,
                          "`.tag` belongs to the selection branch, not the pushing one")
        XCTAssertLessThan(pushBranch.lowerBound, pushed.lowerBound,
                          "and the push belongs to the pushing branch")
        XCTAssertFalse(row.contains("NavigationLink"),
                       "the compact row is not a link: the disclosure indicator a "
                       + "`NavigationLink(value:)` draws cannot be hidden on iOS 17/18, so the row "
                       + "pushes its frame through `AppModel.push` instead")
        XCTAssertLessThan(selectionBranch.lowerBound, pushBranch.lowerBound)
        XCTAssertEqual(row.components(separatedBy: "label").count - 1, 5,
                       "the row's content is built once and shared by both branches")

        // ...and its actions attach to the row, never to what the row is made of. `.swipeActions`
        // and `.contextMenu` are read off the view the `List` hosts as its row; a `Button` does not
        // pass them up from its label, so holding them inside that label — which is where the
        // compact row carried them — leaves a session row that cannot be swiped or long-pressed.
        // The shell therefore hands the wrapped row to `swipeable`, which attaches them outside it.
        XCTAssertTrue(shellSource.contains("swipeable(wrapped)"))
        let swipeable = code(try slice(shellSource, from: "    private func systemSwipeActions<Row: View>(_ row: Row) -> some View {",
                                       to: "\n    }"))
        XCTAssertTrue(swipeable.contains("row\n            .swipeActions(edge: .leading"))
        XCTAssertTrue(swipeable.contains(".contextMenu { LazyContextMenu(build: menu) }"))

        // Who gets which shape: the compact shell asks for the pushing one, and the three-column
        // shell takes the default. `MainView` reaches the column through `SectionContent`, so the
        // default is what it gets.
        XCTAssertTrue(code(try appSource("Views/CompactShell.swift"))
            .contains("AgentContentColumn(rowNavigation: .push)"))
        let main = code(try appSource("Views/MainView.swift"))
        XCTAssertFalse(main.contains("rowNavigation: .push"),
                       "the three-column shell keeps the List's selection")
        XCTAssertTrue(main.contains("AgentContentColumn()"),
                      "and reaches the column with its default shape")

        // The projection those three-column rows select through: it reads the top of the stack and
        // writes through `selectConsole` — which replaces the page the detail pane shows, and over
        // a folder's page (a folder row's, design §3.3) pushes instead, so the folder stays the
        // column's list — so the detail pane can never show something else.
        let projection = code(try slice(try appSource("AppModel.swift"),
                                        from: "var selectedAgentSessionID: String? {",
                                        to: "var composingAgentSession: Bool {"))
        XCTAssertTrue(projection.contains("get { nav.focusedConsoleSessionID }"),
                      "the selection IS the console on top of the stack")
        XCTAssertTrue(projection
            .contains("nav.selectConsole(.console(sessionID: id, origin: .list))"),
                      "and selecting replaces the page the detail pane shows")
    }

    /// Every fact the shells read is a read of the stack, and every write is a stack transition:
    /// nothing here keeps a copy that could disagree with what SwiftUI has pushed.
    func testTheModelKeepsNoCopyOfWhatTheStackAlreadySays() throws {
        // Sliced from the raw file (its end anchors are the comments that follow each block), then
        // stripped, so a comment can't stand in for the code a check is about.
        let app = try appSource("AppModel.swift")
        let model = code(app)

        XCTAssertTrue(model.contains("focusedConsoleSessionID: String? { nav.focusedConsoleSessionID }"))

        let root = code(try slice(app, from: "var sectionAtRoot: Bool {",
                                  to: "/// ⌘D: complete the open"))
        XCTAssertTrue(root.contains("case .agents:  return nav.sectionAtRoot"),
                      "at root is an empty stack, not two fields that could disagree with it")

        // The ways into a console pick the frame they push, and how it was opened rides that
        // frame instead of a shadow variable with an assignment-ordering convention. Each one hands
        // its frame to `show` now; that the entries write nothing else, and that `show` is the one
        // place the transition happens, is `NavigationEntrancesWiringTests`'.
        let entries = [
            ("func openNeedsYouSession(_ s: Session) {", "\n    }",
             "show(.console(sessionID: s.id, origin: .banner)"),
            ("func openAgent(_ id: String) {", "\n    }",
             "nav.switchWorkspace(from: selectedAgentID, to: id, folders: sessionFolders)"),
        ]
        for (start, end, transition) in entries {
            let fn = code(try slice(app, from: start, to: end))
            XCTAssertTrue(fn.contains(transition), "\(start) navigates by \(transition)")
        }
        let route = code(try slice(app, from: "private func openSession(_ id: String) {",
                                   to: "guard !sessions.contains(where:"))
        XCTAssertTrue(route.contains("show(.console(sessionID: id, origin: .deepLink), agent: agentID(for: id), folder: folder)"),
                      "a deep link / search hit is the same 'select this session' act")
        let drop = code(try slice(app, from: "private func dropIfOpen(_ id: String) {",
                                  to: "/// Remove every local fallback"))
        XCTAssertTrue(drop.contains("nav.removeConsole(id)"),
                      "completing a session takes its console off the stack")
        let reset = code(try slice(app, from: "private func resetNavigation() {",
                                   to: "/// Wire up notifications."))
        XCTAssertTrue(reset.contains("nav = NavState()"),
                      "signing out drops every section's stack")
    }

    /// The draft and a console are two frames of one stack, so creating a session from the draft
    /// replaces the page you are on — in both shells, through one model call. The compact compose
    /// page no longer hosts the created console in local state beside a second mechanism's push.
    func testTheDraftAndItsConsoleAreTwoFramesOfOneStack() throws {
        // Raw for the blocks whose end anchor is the comment that follows them, stripped for the
        // checks themselves (so a comment can't stand in for the code).
        let raw = try appSource("Views/CompactShell.swift")
        let frames = code(try slice(raw, from: "case .compose(let agentID, let folderID):", to: "default:"))
        XCTAssertTrue(frames.contains("AgentComposePage(agentID: agentID, folderID: folderID)"))
        XCTAssertTrue(frames.contains("AgentConsolePage(sessionID: sessionID)"))

        let page = code(try slice(raw, from: "private struct AgentComposePage: View {",
                                  to: "private struct AgentConsolePage: View {"))
        XCTAssertFalse(page.contains("@State"), "no local copy of the created session")
        XCTAssertFalse(page.contains("ConsoleView("), "the page does not host a console itself")
        XCTAssertTrue(page.contains("model.openCreatedAgentSession(session)"),
                      "creating the session is the one navigation both shells take")

        let created = code(try slice(try appSource("AppModel.swift"),
                                     from: "func openCreatedAgentSession(_ session: Session) {",
                                     to: "\n    }"))
        XCTAssertTrue(created
            .contains("nav.replaceTop(with: .console(sessionID: session.id, origin: .list))"),
                      "and it swaps the draft's frame for that session's console, in place")

        // A console is never a drawer destination's own page: it keeps the system back-swipe.
        let console = code(try slice(raw, from: "private struct AgentConsolePage: View {",
                                     to: "/// Toggles the enclosing"))
        XCTAssertFalse(console.contains("SwipeBackGestureToggle"))
    }

    /// Both wide shells (iPad and macOS) keep the detail column beside the session list, so the Agents
    /// stack's root needs a page of its own there: the new-session draft, as web's right pane composes
    /// when nothing is selected. It is the detail view's reading of an empty stack, not a `.compose`
    /// frame the model pushes — both iOS shells share the stack, and a frame pushed for the wide one
    /// would open the phone's on a draft instead of its list once the window narrows. Drawn unasked it
    /// takes no focus (a keyboard raised on every launch and workspace switch covers half the screen);
    /// ✎ / New session focuses that same view in place.
    func testTheWideDetailOpensTheStacksRootOnAnUnfocusedDraft() throws {
        let views = try appSource("Views/AgentsView.swift")
        let shows = code(try slice(views, from: "private var showsDraft: Bool {", to: "\n    }"))
        let ios = try slice(shows, from: "#if os(iOS)", to: "#else")
        let mac = try slice(shows, from: "#else", to: "#endif")
        XCTAssertTrue(ios.contains("return app.composingAgentSession || app.sectionAtRoot || app.folderPage != nil"),
                      "on iOS the pane's root is the draft too — an empty stack, or only the column's folder")
        XCTAssertTrue(mac.contains("return app.composingAgentSession || app.sectionAtRoot || app.folderPage != nil"),
                      "on macOS the pane's root and open folder with no session selected show the draft too, matching web")
        XCTAssertTrue(mac.contains("app.selectedAgentSessionID == nil && app.macProjectColumnAddress == nil"),
                      "on macOS folding a project column with no session open also falls back to the draft")

        let main = code(try appSource("Views/MainView.swift"))
        let panelDetail = try slice(main, from: "private var showsDetail: Bool {", to: "case .projects:")
        XCTAssertTrue(panelDetail.contains("let hasWorkspace = model.consoleRegistry != nil"),
                      "MacPagePanel keeps the detail pane beside the session list whenever a workspace is loaded")
        XCTAssertTrue(panelDetail.contains("|| hasWorkspace"),
                      "so no-session-selected renders NewSessionView on the right instead of stretching the list")

        let detail = code(try slice(views, from: "struct AgentConsoleDetail: View {",
                                    to: "struct NewSessionView: View {"))
        XCTAssertTrue(detail.contains("if showsDraft, let registry = app.consoleRegistry"),
                      "one branch draws both drafts, so ✎ over the root's keeps what was typed")
        XCTAssertTrue(detail.contains("focusesComposer: app.composingAgentSession"),
                      "and only the draft someone asked for takes focus")

        let draft = code(try slice(views, from: "struct NewSessionView: View {",
                                   to: "struct AgentSessionRow: View {"))
        XCTAssertTrue(draft.contains("focusesComposer: Bool = true,"),
                      "the phone's pushed draft and macOS's focus as before")
        XCTAssertTrue(draft.contains("ComposerView(console: draft, autoFocus: focusesComposer)"))
        XCTAssertFalse(code(try appSource("Views/CompactShell.swift")).contains("focusesComposer:"),
                       "the phone's draft is always one someone asked for")

        let composer = code(try appSource("Views/ComposerView.swift"))
        XCTAssertTrue(composer.contains(".onChange(of: autoFocus) { _, now in"),
                      "✎ turns focus on for a field that is already showing")
        XCTAssertTrue(composer.contains("if autoFocus { DispatchQueue.main.async { requestFocus() } }"),
                      "on macOS a draft inserted by ⌘N takes the caret once its field is in the window")
        XCTAssertTrue(draft.contains(".onChange(of: app.newSessionFocusRequests)"),
                      "⌘N over a draft already showing puts the caret back in its box")
        XCTAssertTrue(try appSource("AppModel.swift").contains("newSessionFocusRequests &+= 1"),
                      "every New session asks for that focus")

        let landing = code(try slice(try appSource("AppModel.swift"),
                                     from: "private func resolveDefaultLanding() {", to: "\n    }"))
        XCTAssertFalse(landing.contains(".compose("),
                       "the launch lands on a workspace's root, not on a pushed draft")
    }

    /// A wide shell's session column draws a folder as the frame at the bottom of the stack (§3.3), so
    /// a folder open with nothing selected is the pane's root as well. The draft there is the one the
    /// folder page's ✎ / New session opens — filed in that folder, under the same identity, so pressing
    /// it focuses the draft rather than starting over — and the session it creates is selected as a
    /// row's is: pushed over the folder, which stays the column's page, where replacing the top would
    /// have closed it.
    func testAFolderWithNothingOpenIsTheWidePanesRootToo() throws {
        let views = try appSource("Views/AgentsView.swift")
        let folder = code(try slice(views, from: "private var draftFolderID: String? {", to: "\n    }"))
        XCTAssertTrue(folder.contains("if !app.composingAgentSession {"),
                      "the root's draft files in the folder the column shows on both iOS and macOS")
        XCTAssertTrue(folder.contains("return app.folderPage?.folderID ?? app.folderColumn?.folderID"),
                      "on macOS the frameless draft files in the open folder even after a project column is folded")
        XCTAssertTrue(folder.contains("return app.folderPage?.folderID"),
                      "on iOS the frameless draft files in the open folder")
        XCTAssertTrue(folder.contains("return app.composingFolderID"),
                      "a draft with a frame files where its frame says")

        let detail = code(try slice(views, from: "struct AgentConsoleDetail: View {",
                                    to: "struct NewSessionView: View {"))
        XCTAssertTrue(detail.contains("folderID: draftFolderID,"))
        XCTAssertTrue(detail.contains(".id(newSessionDraftIdentity(agent, folderID: draftFolderID))"),
                      "the folder ✎ names is the root draft's identity too")

        let created = code(try slice(try appSource("AppModel.swift"),
                                     from: "func openCreatedAgentSession(_ session: Session) {",
                                     to: "\n    }"))
        let replace = try XCTUnwrap(created.range(of: "nav.replaceTop(with: .console(sessionID: session.id, origin: .list))"))
        let select = try XCTUnwrap(created.range(of: "selectedAgentSessionID = session.id"),
                                   "a draft without a frame selects its session")
        let branch = try XCTUnwrap(created.range(of: "if composingAgentSession {"))
        XCTAssertLessThan(branch.lowerBound, replace.lowerBound)
        XCTAssertLessThan(replace.lowerBound, select.lowerBound,
                          "the draft's own frame is replaced; only the frameless one selects")
    }

    /// The draft an iPad draws sits beside a session column that already names its workspace, so it
    /// leaves the navigation bar's workspace title to the phone's pushed draft.
    func testTheWideDraftLeavesTheWorkspaceTitleToTheColumn() throws {
        let views = try appSource("Views/AgentsView.swift")
        let detail = code(try slice(views, from: "struct AgentConsoleDetail: View {",
                                    to: "struct NewSessionView: View {"))
        XCTAssertTrue(detail.contains("workspaceTitleInBar: false"))
        let draft = code(try slice(views, from: "struct NewSessionView: View {",
                                   to: "struct AgentSessionRow: View {"))
        XCTAssertTrue(draft.contains("workspaceTitleInBar: Bool = true,"))
        let bar = try slice(draft, from: ".toolbar {", to: "ToolbarItem(placement: .principal) { WorkspaceTitle(name: agent.name) }")
        XCTAssertTrue(bar.contains("if workspaceTitleInBar {"), "the flag controls the bar's title")
        XCTAssertFalse(code(try appSource("Views/CompactShell.swift")).contains("workspaceTitleInBar:"),
                       "the phone's draft keeps it")
    }

    /// The two things the compact shell used to keep *about itself*, and the tap that repaired the
    /// tear between them, are gone — from the code and from the comments, since the acceptance for
    /// this step is a plain `grep` over these directories.
    func testTheStrandedSelectionAndItsRepairsAreGone() throws {
        let sources = [
            "src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/AgentsView.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/CompactShell.swift",
            "src/macos/OrbitApp/Sources/OrbitApp/Views/MainView.swift",
            "src/ios/Sources/OrbitiOSApp.swift",
        ]
        // Spelled in halves on purpose: the names this list guards against are themselves grepped
        // for across `src/macos` and `src/ios` (that is a criterion of the step that closed this
        // out), so the guard must not be a hit of its own. They are joined at run time, which keeps
        // the comparison exact.
        let staleNames = ["usesCompact" + "Shell",
                          "recentsConsole" + "SessionID",
                          "composedConsole" + "SessionID",
                          "reopen" + "SelectedRow",
                          "rearms" + "Tap",
                          "$model.composing" + "AgentSession"]
        for stale in staleNames {
            for path in sources {
                XCTAssertFalse(try source(path).contains(stale),
                               "\(path) still mentions \(stale)")
            }
        }
        // The section-switch cleanup that flag guarded: switching sections must not clear Agents'
        // pushes any more — the stack survives the switch, that being the point of keeping one per
        // section. A second clearing site is what used to strand the row.
        let setter = code(try slice(try appSource("AppModel.swift"),
                                    from: "var selectedSection: AppSection {",
                                    to: "/// Latches the one-shot default-landing"))
        XCTAssertFalse(setter.contains("selectedAgentSessionID"),
                       "a section switch leaves the Agents stack alone")
    }
}
