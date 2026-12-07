import Foundation
import XCTest

/// SwiftUI doesn't exist on Linux, so nothing here compiles the app shells. These hold the Projects
/// section and the drawer that leads to it to the source they are: the section's stack is the only
/// copy of which project is showing, the three-column shells select through a projection of it, and
/// the iPhone drawer leads with the work — Projects, Tasks — above the Workspaces, with the open
/// projects closing the rail where the task lists and Recents used to be.
final class ProjectsWiringTests: XCTestCase {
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

    private func slice(_ text: String, from start: String, to end: String) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`")
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    private func assertInOrder(_ text: String, _ pieces: [String], _ what: String) throws {
        var from = text.startIndex
        for piece in pieces {
            let found = try XCTUnwrap(text.range(of: piece, range: from..<text.endIndex),
                                      "\(what): `\(piece)` is missing or out of order")
            from = found.upperBound
        }
    }

    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    func testTheCompactProjectsSectionIsAStackBoundToItsOwnStack() throws {
        let shell = try appSource("Views/CompactShell.swift")
        let projects = code(try slice(shell, from: "case .projects:", to: "case .runners:"))
        XCTAssertTrue(projects.contains("NavigationStack(path: $model.nav.path)"))
        XCTAssertTrue(projects.contains("ProjectsListView(rowNavigation: .push)"))
        XCTAssertTrue(projects.contains("case .projectDetail(let projectID, _):"))
        XCTAssertTrue(projects.contains("ProjectDetailView(projectID: projectID)"))
        // A project's task opens over the project's page on this stack, so the back swipe returns to
        // the project. It used to open in Tasks — whose every-task scope is the tasks outside
        // projects since 2026-09-26 — where back landed on a list the task is not in.
        XCTAssertTrue(projects.contains("case .taskDetail(let taskID):       TaskDetailPage(taskID: taskID)"),
                      "a project's task is a page of the Projects stack")
    }

    /// A task row on a project's page — and the other task links on it: the graph, the held tasks,
    /// an item's task — pushes the task over the page, on the phone and in the wide shells alike.
    /// The wide shells' pane draws that task over its project with the way back to it, and the task
    /// page's project line, over that project's page, goes back down to it instead of stacking a
    /// second copy of the page (the web's project page opens its tasks the same way).
    func testAProjectsTaskOpensOverItsPageAndItsProjectLineGoesBack() throws {
        let view = code(try appSource("Views/ProjectsView.swift"))
        let open = try slice(view, from: "private func openTask(_ taskID: String) {", to: "\n    }")
        XCTAssertTrue(open.contains("model.push(.taskDetail(taskID: taskID))"))
        XCTAssertFalse(open.contains("route(to: .task"), "not in Tasks")

        let pane = try slice(view, from: "struct ProjectDetailPane: View {", to: "\n}\n")
        let task = try XCTUnwrap(pane.range(of: "if let taskID = model.nav.taskDetailOnTop, model.nav.projectBeneathTask != nil {"),
                                 "the pane draws a task only over its project's page")
        let project = try XCTUnwrap(pane.range(of: "} else if let id = model.selectedProjectID {"))
        XCTAssertTrue(task.lowerBound < project.lowerBound, "the task on top wins over the page under it")
        XCTAssertTrue(pane.contains("TaskDetailPage(taskID: taskID)"))
        XCTAssertTrue(pane.contains("Button { model.nav.pop() }"), "with the way back to the page")

        let tasks = code(try appSource("Views/TasksView.swift"))
        let line = try slice(tasks, from: "private func projectLine(_ project: TaskProjectRef) -> some View {", to: "label: {")
        // The page's own press (owner decision 2026-11-12): over a page it first takes the task
        // sheet down, then goes to the project as it always did; in the Tasks pane nothing is over
        // the page, so that step is skipped and `model.openTaskProject` is still the line.
        XCTAssertTrue(line.contains("openTaskProject(project.id)"))

        let app = code(try appSource("AppModel.swift"))
        let back = try slice(app, from: "func openTaskProject(_ id: String) {", to: "\n    }")
        let pop = try XCTUnwrap(back.range(of: "if nav.returnToProject(id) { return }"))
        let openIt = try XCTUnwrap(back.range(of: "openProject(id)"))
        XCTAssertTrue(pop.lowerBound < openIt.lowerBound, "back down when the page is right there, open it otherwise")

        // Selecting in the wide shells' list takes a task open over the project with it — except
        // selecting the same project again, which is no change.
        let selected = try slice(app, from: "var selectedProjectID: String? {", to: "\n    }\n")
        XCTAssertTrue(selected.contains("if nav.projectBeneathTask != nil {"))
        XCTAssertTrue(selected.contains("nav.pop()"))
    }

    func testTheThreeColumnShellsSelectThroughAProjectionOfTheStack() throws {
        let main = code(try appSource("Views/MainView.swift"))
        XCTAssertTrue(main.contains("case .projects:\n            ProjectsListView()"))
        XCTAssertTrue(main.contains("case .projects:\n            ProjectDetailPane()"))
        let app = code(try appSource("AppModel.swift"))
        let selected = try slice(app, from: "var selectedProjectID: String? {", to: "\n    }\n")
        XCTAssertTrue(selected.contains("get { nav.selectedProjectID }"))
        XCTAssertTrue(selected.contains("nav.replaceTop(with: .projectDetail(projectID: id))"))
        let list = code(try appSource("Views/ProjectsView.swift"))
        XCTAssertTrue(list.contains("List(selection: rowNavigation == .selection ? $model.selectedProjectID : nil)"))
        XCTAssertTrue(list.contains("model.push(.projectDetail(projectID: project.id))"))
    }

    /// A task that arrives from outside — a notification, a link, ⌘K, a dependency jumped to from
    /// another task — is routed into Tasks at once, as every route lands at once; when its row says
    /// it is a project's, it moves over that project's page (the web's `/tasks/<id>` does the same).
    /// Only while the reader is still on that task: a read that answers after they moved on moves
    /// nothing.
    func testARoutedProjectTaskMovesOverItsProjectsPage() throws {
        let app = code(try appSource("AppModel.swift"))
        let route = try slice(app, from: "case .task(let id):", to: "case .list(let id):")
        let lands = try XCTUnwrap(route.range(of: "selectedTaskID = id"))
        let moves = try XCTUnwrap(route.range(of: "rehomeProjectTask(id)"), "the route asks where the task lives")
        XCTAssertTrue(lands.lowerBound < moves.lowerBound, "after landing, not instead of it")

        let rehome = try slice(app, from: "private func rehomeProjectTask(_ id: String) {", to: "\n    }\n")
        XCTAssertTrue(rehome.contains("guard let row = try? await api.taskRow(id), let project = row.projectId else { return }"),
                      "the light row read, and a task in no project moves nowhere")
        let still = try XCTUnwrap(rehome.range(of:
            "guard let self, self.selectedSection == .tasks,\n                  self.selectedTaskID.map(PublicID.storageKey) == PublicID.storageKey(id) else { return }"),
            "only while the reader is still on that task")
        let move = try XCTUnwrap(rehome.range(of: "self.nav.moveTaskOverProject(id, project: PublicID.toPublic(project))"))
        let section = try XCTUnwrap(rehome.range(of: "self.selectedSection = .projects"))
        XCTAssertTrue(still.lowerBound < move.lowerBound && move.lowerBound < section.lowerBound,
                      "check, move the frames, then switch — the switch re-points the detail store")
    }

    func testTheDrawerLeadsWithTheWorkAndClosesWithTheOpenProjects() throws {
        let shell = try appSource("Views/CompactShell.swift")
        let rail = code(try slice(shell, from: "            List {", to: "            .listStyle(.plain)"))
        let order = ["ForEach(DrawerWorkLogic.rows(", "workspacesHeader", "agentsRows", "projectRows"]
        let positions = order.map { rail.range(of: $0)?.lowerBound }
        XCTAssertFalse(positions.contains(nil), "the rail lost one of \(order)")
        XCTAssertEqual(positions.compactMap { $0 }, positions.compactMap { $0 }.sorted(),
                       "the rail reads work, then Workspaces, then the open projects")
        XCTAssertFalse(rail.contains("recentsRows"), "Recents is not in the drawer")
        XCTAssertFalse(rail.contains("taskRows"), "the task lists are not in the drawer")
        let row = code(try slice(shell, from: "private func projectRow(", to: ".drawerRow()"))
        XCTAssertTrue(row.contains("open(.project(projectID: project.id))"))
    }

    /// Every drawer row is a destination (the owner's design, 2026-10-05): its highlight is
    /// `drawerDestination` and its tap is `openDrawerDestination`, the same read — so a row that does
    /// not draw as selected always goes somewhere (the owner's report: a workspace tapped from a
    /// project's sessions page left that page up). A project row's destination is its sessions page.
    func testEveryDrawerRowIsADestinationItsHighlightAndTapReadAlike() throws {
        let shell = code(try appSource("Views/CompactShell.swift"))
        let rows: [(String, String)] = [
            ("private func sectionRow(", ".section(section)"),
            ("private var projectsRow: some View {", ".section(.projects)"),
            ("private var wikiRow: some View {", ".section(.wiki)"),
            ("private func agentRow(", ".workspace(agentID: agent.id)"),
            ("private func projectRow(", ".project(projectID: project.id)"),
        ]
        for (row, destination) in rows {
            let body = try slice(shell, from: row, to: ".drawerRow()")
            XCTAssertTrue(body.contains("let selected = model.drawerDestination == \(destination)"),
                          "`\(row)` is selected while the screen is \(destination)")
            XCTAssertTrue(body.contains("open(\(destination))"), "and its tap opens \(destination)")
            XCTAssertFalse(body.contains("model.nav."), "`\(row)` edits no stack itself")
        }
        let open = try slice(shell, from: "private func open(_ destination: DrawerDestination) {", to: "\n    }")
        XCTAssertTrue(open.contains("model.openDrawerDestination(destination, inColumn: inSidebarColumn)"))
        XCTAssertTrue(open.contains("close()"))

        let app = code(try appSource("AppModel.swift"))
        XCTAssertTrue(app.contains("var drawerDestination: DrawerDestination { nav.drawerDestination(agentID: selectedAgentID) }"))
        let entry = try slice(app, from: "func openDrawerDestination(_ destination: DrawerDestination, inColumn: Bool) {",
                              to: "\n    }\n")
        XCTAssertTrue(entry.contains("guard destination != drawerDestination else { return }"),
                      "the selected row's tap only closes the drawer")
        XCTAssertTrue(entry.contains("nav.switchWorkspace(from: selectedAgentID, to: agentID, folders: sessionFolders)"),
                      "another workspace's row lands on the folder page its list was left on")
        let project = try slice(app, from: "func openProjectSessions(_ projectID: String, inColumn: Bool) {",
                                to: "\n    }\n")
        XCTAssertTrue(project.contains("$0.projectMembership?.role == .coordinator"), "over the coordinator's workspace")
        XCTAssertTrue(project.contains("nav.path = [.sessionProject(address, asDestination: true)]"),
                      "a phone's whole stack, the project's own page")
        XCTAssertTrue(project.contains("nav.enterProjectSessions(address, asDestination: true)"), "the iPad's list column only")
    }

    /// The left edge opens the drawer exactly on a destination's own page — a section's root, a
    /// project's sessions page put up as the project's own — and is the system back-swipe on any page
    /// pushed over one. The strip and the sessions page's toggle read the same fact, so they cannot
    /// disagree about the edge. A sessions page a session list's row pushed is a plain page over that
    /// list (owner, 2026-10-06): the system back button, and the swipe back to the list.
    func testTheLeftEdgeOpensTheDrawerOnADestinationsOwnPage() throws {
        let shell = code(try appSource("Views/CompactShell.swift"))
        XCTAssertTrue(shell.contains("if !drawerOpen && model.atDestinationRoot {"),
                      "the drawer-open strip is up on a destination's own page")
        let agents = try slice(shell, from: "case .agents:", to: "case .projects:")
        XCTAssertTrue(agents.contains(
            "case .sessionProject(let address, asDestination: false): SessionProjectPage(address: address)\n"
            + "                            case .sessionProject(let address, asDestination: true): SessionProjectPage(address: address)\n"),
                      "a list row's sessions page keeps the system back button and back-swipe")
        XCTAssertTrue(agents.contains(
            "SessionProjectPage(address: address)\n                                .background { SwipeBackGestureToggle(enabled: !model.atDestinationRoot) }"),
                      "and the system back-swipe is off on the sessions page while it is on top")
        XCTAssertTrue(agents.contains(
            ".background { SwipeBackGestureToggle(enabled: !model.atDestinationRoot) }\n                                .navigationBarBackButtonHidden()\n                                .drawerToggle(open: openDrawer)"),
                      "and it leads with the drawer's hamburger, as the session list does, not a back button")
        XCTAssertTrue(agents.contains(
            "MachineDraftPage(runnerID: runnerID)\n                                    .background { SwipeBackGestureToggle(enabled: !model.atDestinationRoot) }\n"
            + "                                    .navigationBarBackButtonHidden()\n                                    .drawerToggle(open: openDrawer)"),
                      "a machine's new session page is its Set up row's own page, and leads the same way")
        XCTAssertTrue(agents.contains(
            "GuestSessionView(sessionID: sessionID)\n                                    .id(sessionID)\n"
            + "                                    .background { SwipeBackGestureToggle(enabled: !model.atDestinationRoot) }\n"
            + "                                    .navigationBarBackButtonHidden()\n                                    .drawerToggle(open: openDrawer)"),
                      "a shared session's guest view is its Shared with me row's own page, and leads the same way")
        XCTAssertEqual(shell.components(separatedBy: "SwipeBackGestureToggle(enabled:").count - 1, 3,
                       "no other page turns the system back-swipe off")
        let toggle = try slice(shell, from: "private func setSwipeBacks(enabled: Bool) {", to: "\n        }")
        XCTAssertTrue(toggle.contains("interactiveContentPopGestureRecognizer?.isEnabled = enabled"),
                      "iOS 26's swipe-back from anywhere in the content included")
        let app = code(try appSource("AppModel.swift"))
        XCTAssertTrue(app.contains("var atDestinationRoot: Bool { nav.atDestinationRoot }"))

        // CompactShell.body must read `model.atDestinationRoot` outside `GeometryReader`'s
        // closure so `CompactShell` itself invalidates on stack pushes, `openDrag` must guard
        // `model.atDestinationRoot` in both phases, and leaving a destination root must dismiss
        // any open drawer / live drag.
        let bodyBeforeGeo = try slice(shell, from: "struct CompactShell: View {", to: "GeometryReader { geo in")
        XCTAssertTrue(bodyBeforeGeo.contains("let atDestinationRoot = model.atDestinationRoot"),
                      "CompactShell.body tracks atDestinationRoot outside GeometryReader")
        let shellBody = try slice(shell, from: "struct CompactShell: View {", to: "private func drawerWidth(_ w: CGFloat) -> CGFloat")
        XCTAssertTrue(shellBody.contains(".onChange(of: atDestinationRoot)"),
                      "leaving a destination root cancels any open drawer or live drag")
        let openDrag = try slice(shell, from: "private func openDrag(width w: CGFloat) -> some Gesture {",
                                 to: "private func closeDrag(width w: CGFloat) -> some Gesture {")
        XCTAssertEqual(openDrag.components(separatedBy: "guard !drawerOpen, model.atDestinationRoot else {").count - 1, 2,
                       "openDrag guards atDestinationRoot in both onChanged and onEnded")
    }

    /// The iPad's sidebar is this same drawer, seated in the split's first column (the owner's pick,
    /// 2026-10-01, docs/mocks/ipad-sidebar-reuse-drawer): one rail on both, so the counts, the open
    /// projects and the New session / Settings bar come with it, and the Manage group and account row
    /// it replaced are gone — Settings holds Runners, Admin and Sign out. macOS keeps its source list.
    /// In the column the drawer closes nothing, its title and search ride the column's bar beside the
    /// system's sidebar toggle, and a work row only switches section, as the source list did: the list
    /// column is on screen anyway, and the detail keeps the page it had.
    /// The Mac's rail is the drawer's (the owner's picks on docs/mocks/macos-sidebar, 01, 2026-11-12), drawn as the
    /// web's (docs/mocks/macos-web-alignment, Shared foundation): the work first with its amber counts, then the
    /// Workspaces group one line each with the drawer's row and a ⌘ hint, then every open project. No New session in
    /// the rail, and no Following, Settings or Admin rows: the footer's account menu (and ⌘,) reach them — with no
    /// gear beside it (owner ruling 3, 2026-12-01).
    func testTheMacSidebarIsTheDrawersRail() throws {
        let main = code(try appSource("Views/MainView.swift"))
        let sidebar = try slice(main, from: "struct SectionSidebar: View {", to: "struct AccountFooter: View {")
        try assertInOrder(sidebar, ["ForEach(sections) { row in",
                                    "SidebarGroup(title: AppSection.agents.title", "expanded: $workspacesExpanded",
                                    "ForEach(projects) { row in"],
                          "the drawer's order")
        XCTAssertTrue(sidebar.contains("model.projects?.drawerProjects(coordinators: model.projectCoordinators)"),
                      "every open project, as the drawer lists them")
        XCTAssertTrue(sidebar.contains("WorkspaceNavigationRow("), "the drawer's workspace row")
        XCTAssertTrue(sidebar.contains("shortcut: shortcutIndex[agent.id]"))
        // The rail itself: everything before the workspace row's right-click menu.
        let rail = try slice(sidebar, from: "struct SectionSidebar: View {", to: "private func workspaceMenu(")
        for gone in ["newSessionInCurrentAgent", ".following", ".admin", "AppSection.visible"] {
            XCTAssertFalse(rail.contains(gone), "the rail has no \(gone)")
        }
        // A project row opens the project's sessions page in the session column, as the iPad's does.
        XCTAssertTrue(sidebar.contains("model.openProjectSessions(id, inColumn: true)"))
        // Each project row matches the web's ProjectRow: a leading status dot (not square.grid.2x2)
        // in the icon column and an independent trailing needs-you count (no trailing spinner).
        let macProjectRow = try slice(sidebar, from: "private func projectRow(_ row: SidebarProjectRow) -> some View {", to: "\n    }\n")
        XCTAssertTrue(macProjectRow.contains("SidebarProjectDot(working: row.working)"))
        XCTAssertTrue(macProjectRow.contains("if row.needsYou > 0 {\n                NeedsYouCountCapsule(count: row.needsYou)"))
        XCTAssertFalse(macProjectRow.contains("AppSection.projects.systemImage"),
                       "project list rows draw the status dot, not the section's 2x2 grid icon")
        XCTAssertFalse(macProjectRow.contains("SpinnerGlyph"),
                       "work in flight pulses the leading dot rather than adding a trailing spinner")
        let dot = try slice(sidebar, from: "private struct SidebarProjectDot: View {", to: "private struct SidebarGroup<")
        XCTAssertTrue(dot.contains("OrbitTokens.Palette.dotIdle"))
        XCTAssertTrue(dot.contains("OrbitTokens.Palette.brand"))
        XCTAssertTrue(dot.contains("MacPulsingDotView("))
        // A workspace row's right-click menu (board 01, owner 2026-11-12).
        let menu = try slice(sidebar, from: "private func workspaceMenu(", to: "private func openWorkspace(")
        try assertInOrder(menu, ["Button(\"New Session\")", "Button(\"Open Sessions\")", "Button(\"Workspace Settings…\")",
                                 "Button(\"Copy Path\")", "Button(\"Show Machine\")"], "the menu's items")
        XCTAssertTrue(sidebar.contains(".contextMenu { workspaceMenu(agent) }"))
        let footer = try slice(main, from: "struct AccountFooter: View {", to: "struct AccountAvatar: View {")
        try assertInOrder(footer, ["Button(AppSection.settings.title) { model.selectedSection = .settings }",
                                   "if isAdmin {", "Button(AppSection.admin.title) { model.selectedSection = .admin }",
                                   "Button(AppSection.following.title) { model.selectedSection = .following }",
                                   "Button(\"Sign out\", role: .destructive)"],
                          "the account menu")
        XCTAssertFalse(footer.contains("Button { model.selectedSection = .settings }"),
                       "no gear beside the account (owner ruling 3): Settings is the menu's first item, and ⌘,")
    }

    /// The `#if os(macOS)` … `#endif` blocks at the top level of a file, nested `#if`s inside them
    /// included.
    private func macOSOnlyBlocks(_ text: String) -> [String] {
        var blocks: [String] = []
        var current: [Substring]? = nil
        var depth = 0
        for line in text.split(separator: "\n", omittingEmptySubsequences: false) {
            let trimmed = line.trimmingCharacters(in: .whitespaces)
            if current == nil {
                if line == "#if os(macOS)" { current = [line]; depth = 1 }
                continue
            }
            current!.append(line)
            if trimmed.hasPrefix("#if") { depth += 1 }
            if trimmed.hasPrefix("#endif") {
                depth -= 1
                if depth == 0 { blocks.append(current!.joined(separator: "\n")); current = nil }
            }
        }
        return blocks
    }

    func testTheIPadSidebarIsTheDrawer() throws {
        let main = code(try appSource("Views/MainView.swift"))
        let sidebar = try slice(main, from: "private var sidebar: some View {", to: "\n    }\n")
        XCTAssertTrue(sidebar.contains("#if os(iOS)\n        NavigationDrawer(close: {}, live: true, inSidebarColumn: true)"
                                       + "\n        #else\n        SectionSidebar("),
                      "the iPad seats the drawer; macOS keeps its source list")
        // Not the first block: MainView also imports AppKit under its own `#if os(macOS)`.
        let macOS = macOSOnlyBlocks(main).first { $0.contains("struct SectionSidebar: View {") } ?? ""
        XCTAssertTrue(macOS.contains("struct AccountFooter: View {"),
                      "the source list and its account row are macOS's alone")

        let shell = code(try appSource("Views/CompactShell.swift"))
        XCTAssertTrue(shell.contains("\nstruct NavigationDrawer: View {"), "MainView seats it, so it isn't private")
        let drawer = try slice(shell, from: "struct NavigationDrawer: View {", to: "private var actionBar: some View {")
        XCTAssertTrue(drawer.contains("if !inSidebarColumn { drawerHeader }"), "the column draws no header of its own")
        XCTAssertTrue(drawer.contains("if inSidebarColumn { columnBar }"), "its header rides the column's bar")
        let app = code(try appSource("AppModel.swift"))
        let entry = try slice(app, from: "func openDrawerDestination(_ destination: DrawerDestination, inColumn: Bool) {",
                              to: "\n    }\n")
        XCTAssertTrue(entry.contains("selectedSection = section\n            guard !inColumn else { return }"),
                      "in the column a section row only switches section, and Tasks keeps the task the detail shows")
        XCTAssertTrue(entry.contains("} else if inColumn {\n                nav.leaveProjectSessions()"),
                      "and a workspace row only takes the project's page off the list column")
    }

    func testTheProjectPageLeadsWithProgressAndOpensItemsFromTheToolbar() throws {
        let view = code(try appSource("Views/ProjectsView.swift"))
        let page = try slice(view, from: "private func page(", to: ".projectPageListStyle()")
        let order = ["openItemsPageSection(", "overviewSection(", "coordinatorSection(", "runSettingsSection(",
                     "goalSection(", "graphSection(", "blockersSection(", "runQueueSection(", "criteriaSection(",
                     "instructionsSection(", "tasksSection(", "crossingsSection("]
        let positions = order.map { page.range(of: $0)?.lowerBound }
        XCTAssertFalse(positions.contains(nil), "the page lost one of \(order)")
        XCTAssertEqual(positions.compactMap { $0 }, positions.compactMap { $0 }.sorted(),
                       "Open items precede progress (D3 A); the remaining sections keep their order")
        let content = try slice(view, from: "private func content(", to: "private func page(")
        XCTAssertTrue(content.contains("ToolbarItem(placement: .primaryAction) { openItemsEntry(store, document) }"),
                      "the toolbar's Open items stays beside the section")
        let entry = try slice(view, from: "private func openItemsEntry(", to: "private func openItemsPageSection(")
        XCTAssertTrue(entry.contains("pageSheet = .openItems"))
        XCTAssertTrue(entry.contains("summary.count > 0"), "an empty inbox has no badge")
        // D3 A: the section is on the page at all times, with web's header detail and its groups.
        let section = try slice(view, from: "private func openItemsPageSection(", to: "private func openItemsSheet(")
        XCTAssertTrue(section.contains("ProjectPage.openItemsSection(status: document.status, started: document.started,"))
        XCTAssertTrue(section.contains("Text(section.hint)"))
        XCTAssertTrue(section.contains("groupLabel(ProjectPage.needsYouGroup)"))
        XCTAssertTrue(section.contains("if let done = section.done { doneItem(done, store: store, now: now) }"),
                      "the owner's own Record as done… · not asked yet is a Needs you row")
        XCTAssertTrue(section.contains("if let start = section.start { startItem(start, store: store, now: now) }"),
                      "the owner's own Start… stays on the page")
        let sheet = try slice(view, from: "private func openItemsSheet(", to: "private func openItemsSection(")
        XCTAssertTrue(sheet.contains("openItemsSection(store, document, now: context.date)"))
        XCTAssertTrue(sheet.contains("TimelineView(.periodic(from: .now, by: 30))"), "the sheet's countdown keeps updating")
        XCTAssertTrue(sheet.contains(".presentationDetents([.medium, .large])"))
        XCTAssertTrue(sheet.contains("store.openItemsUnread"), "a failed first read offers Retry instead of an empty inbox")
        let overview = try slice(view, from: "private func overviewSection(", to: "private func overviewCell(")
        XCTAssertTrue(overview.contains("openTask(manual.taskId)"),
                      "manual work opens the named task over this project")
        XCTAssertFalse(overview.contains("model.selectedSection = .runners"),
                       "readiness alone cannot diagnose a runner problem")
    }

    /// The lanes and the criteria name the project's main branch: the Work overview off the
    /// integration read the page holds (as the browser's header hands its card `mainBranch`), the
    /// criteria off the project document (as `ProjectAcceptanceCard` reads `integration.upstreamRef`).
    func testTheOverviewAndTheCriteriaNameTheProjectsMainBranch() throws {
        let view = code(try appSource("Views/ProjectsView.swift"))
        let overview = try slice(view, from: "private func overviewSection(", to: "private func overviewCell(")
        XCTAssertTrue(overview.contains("main: RunSettings.mainBranchName(store.integration?.upstreamRef))"))
        let criteria = try slice(view, from: "private func criteriaSection(", to: "private func criterionRow(")
        XCTAssertTrue(criteria.contains("main: RunSettings.mainBranchName(document.integration?.upstreamRef))"))
        let row = try slice(view, from: "private func criterionRow(", to: "\n    }\n")
        XCTAssertTrue(row.contains("ProjectPage.criterionWork(criterion, integrationRef: ref, main: main)"))
    }

    /// A project nobody has started (mock board3 ②) says so in its header, and its Open items lead
    /// with the start: the coordinator's request — whose Review lands on the card in the coordinator
    /// conversation, by Answer's own door and origin, rather than a second copy drawn here — or,
    /// while nobody has asked, the owner's own Start…, which opens that same card over the page.
    func testANotStartedProjectLeadsItsOpenItemsWithTheStart() throws {
        let view = code(try appSource("Views/ProjectsView.swift"))
        XCTAssertTrue(view.contains(
            "if document.status == .open && document.started == false { return StartProject.notStarted }"),
                      "the status tag says Not started for an open project nobody has started")
        let items = try slice(view, from: "private func openItemsSection(", to: "private func startItem(")
        XCTAssertTrue(items.contains("StartProject.pageRow(status: document.status, started: document.started,"))
        XCTAssertTrue(items.contains("if let start { startItem(start, store: store, now: now) }"))

        let row = try slice(view, from: "private func startItem(", to: "private func reviewStart(")
        XCTAssertTrue(row.contains("case .asked(let row):"))
        XCTAssertTrue(row.contains("StartProject.requestSummary($0.settings, main: StartProject.mainBranch("),
                      "the request's row says directly into the main branch the start card opens with")
        XCTAssertTrue(row.contains("suggested: $0.settings.upstreamRef, standing: store.integration))"))
        XCTAssertTrue(row.contains("reviewStart(store)"))
        XCTAssertTrue(row.contains("case .own:"))
        XCTAssertTrue(row.contains("pageSheet = .start"))
        XCTAssertFalse(row.contains("StartProjectCard("),
                       "a request is answered on its card in the conversation; the page draws no second copy")

        // Review is Answer's door with the start card as where it lands — one door, one origin.
        let review = try slice(view, from: "private func reviewStart(", to: "\n    }")
        XCTAssertTrue(review.contains("openCoordinator(store, focus: nil, startCard: true)"))
        let open = try slice(view, from: "private func openCoordinator(", to: "private func replaceCoordinator(")
        XCTAssertTrue(open.contains("focus: item, focusStartCard: startCard)"))
        XCTAssertTrue(open.contains("pageSheet = nil"), "the item panel must not cover the conversation it opens")
        let perform = try slice(view, from: "private func perform(_ action: ProjectOpenItemAction",
                                to: "private func openCoordinator(")
        XCTAssertTrue(perform.contains("pageSheet = nil"), "task/session navigation and Resume also leave the panel")
        let app = code(try appSource("AppModel.swift"))
        let door = try slice(app, from: "func openProjectCoordinator(", to: "\n    }\n")
        XCTAssertTrue(door.contains(
            "if focusStartCard { consoleRegistry?.model(for: id, agentID: agent).focusStartCard() }"))
        XCTAssertEqual(door.components(separatedBy: "origin: ").count - 1, 1,
                       "Review opens the conversation through Answer's entrance and its origin, not one of its own")
        let console = code(try appSource("ConsoleModel.swift"))
        let focus = try slice(console, from: "func focusStartCard() {", to: "\n    }")
        XCTAssertTrue(focus.contains("pendingStartCard = true"))
        XCTAssertTrue(focus.contains("await refreshRulerQuestions(force: true)"),
                      "spent by the read, like an owner item's press: the console is not on screen yet")
        let spend = try slice(console, from: "private func scrollToPendingOwnerItem() {",
                              to: "guard let item = pendingOwnerItem")
        XCTAssertTrue(spend.contains("if case .startProject = $0.kind { return true }"))
        XCTAssertTrue(spend.contains("requestScroll(to: card.id)"))

        // Start… opens the same card, set by the default rule, saying nothing a coordinator said.
        let sheet = try slice(view, from: "struct OwnerStartProjectSheet: View {",
                              to: "private struct MergeCheckEditor: View {")
        XCTAssertTrue(sheet.contains("StartProjectCard("))
        XCTAssertTrue(sheet.contains("askedAt: nil,"))
        XCTAssertTrue(sheet.contains("StartProject.defaultSettings(view: store.integration,"))
        XCTAssertTrue(sheet.contains("StartProject.ownerRequest(settings: settings,"))
        XCTAssertTrue(sheet.contains("StartProject.body(request: request, draft: draft,"))
        XCTAssertTrue(sheet.contains("requestId: nil"))
        XCTAssertTrue(sheet.contains("hasCoordinator: document.coordinatorSessionId != nil,"),
                      "a project nobody coordinates yet is told a start with Automatic on opens one")
        XCTAssertTrue(sheet.contains("StartSettingsDraft(settings, standing: store.integration)"),
                      "the owner's own card opens on the main branch the integration read puts first")
        XCTAssertTrue(sheet.contains("branches: store.integration?.branches,"))
        XCTAssertTrue(sheet.contains("lastMainBranch: store.integration?.lastMainBranch,"))
        XCTAssertFalse(sheet.contains("onChatAbout"), "there is no conversation to talk in over the page")
        let cards = code(try appSource("Views/ApprovalCards.swift"))
        let card = try slice(cards, from: "struct StartProjectCard: View {",
                             to: "private struct CriteriaChangeCardView: View")
        XCTAssertTrue(card.contains("Text(StartProject.howItRunsNote(asked: asked))"),
                      "whose settings these are: the coordinator's suggestion, or the default rule's")
        XCTAssertTrue(card.contains(": StartProject.nobodyAskedLine(hasCoordinator: hasCoordinator))"),
                      "a card nobody asked for quotes nobody")
        XCTAssertFalse(card.contains("checkedLine"),
                       "and no card says Orbit checked the plan (the owner, 2026-10-07)")
        XCTAssertTrue(card.contains("if let onChatAbout { chatButton(onChatAbout) }"))
        let conversation = try slice(cards, from: "private struct StartProjectCardView: View {",
                                     to: "struct StartProjectCard: View {")
        XCTAssertTrue(conversation.contains("StartProjectCard("),
                      "the conversation's card and the page's are one card")
    }

    /// How it runs (mock board3 ③): once the project is started, one block holds every setting the
    /// start card set — Automatic among them, gone from the coordinator card — each written as it is
    /// changed at the door that owns it, and Pause project beside them.
    func testHowItRunsIsOneBlockAndAutomaticLeftTheCoordinatorCard() throws {
        let view = code(try appSource("Views/ProjectsView.swift"))
        let coordinator = try slice(view, from: "private func coordinatorSection(", to: "private func color(")
        XCTAssertFalse(coordinator.contains("Toggle("), "Automatic is How it runs', not the coordinator card's")
        XCTAssertFalse(coordinator.contains("Automatic"))

        let block = try slice(view, from: "private func runSettingsSection(", to: "private func lineSetting(")
        XCTAssertTrue(block.contains("if RunSettings.shown(started: document.started) {"))
        XCTAssertTrue(block.contains("sectionHeader(StartProject.howItRuns, detail: RunSettings.appliesFromNextTask)"))
        XCTAssertTrue(block.contains("Text(RunSettings.notLoaded)"))
        let order = ["lineSetting(", "mainBranchSetting(", "coordinatorSetting(", "atMostSetting(",
                     "mergeCheckSetting(", "escalationSetting(", "pauseSetting("]
        let positions = order.map { block.range(of: $0)?.lowerBound }
        XCTAssertFalse(positions.contains(nil), "the block lost one of \(order)")
        XCTAssertEqual(positions.compactMap { $0 }, positions.compactMap { $0 }.sorted(),
                       "the rows read in the web's order (ProjectRunSettingsCopyParityTests holds the web's)")

        let line = try slice(view, from: "private func lineSetting(", to: "private func lineOption(")
        XCTAssertTrue(line.contains("if view.locked {"))
        XCTAssertTrue(line.contains("systemImage: \"lock.fill\")"), "a locked line is drawn locked")
        XCTAssertTrue(line.contains("RunSettings.lineLocked(since:"), "and says why it can no longer move")
        XCTAssertTrue(line.contains("if RunSettings.storedMainBranch(view) == nil {"),
                      "there, only on a project with no Main branch row: one that has the row says it under the row")
        XCTAssertTrue(line.contains("RunSettings.lineMain(main)"), "Directly into the main branch it stands on")
        // Main branch (board ③ ⑧ ⑩): under the line, picked on the start card's sheet and written the
        // moment it is picked, locked with the line, and drawn only for a project with a repository.
        let branch = try slice(view, from: "private func mainBranchSetting(", to: "private func coordinatorSetting(")
        XCTAssertTrue(branch.contains("if let main = RunSettings.storedMainBranch(view),"))
        XCTAssertTrue(branch.contains("let note = RunSettings.mainBranchNote(view, since:"))
        XCTAssertTrue(branch.contains("if view.locked {"))
        XCTAssertTrue(branch.contains("Label(main, systemImage: \"lock.fill\")"), "a locked branch is drawn locked")
        XCTAssertTrue(branch.contains("pageSheet = .mainBranch"))
        let sheet = try slice(view, from: "case .mainBranch:", to: "case .landingJobs:")
        XCTAssertTrue(sheet.contains("MainBranchPicker(current: main, branches: view.branches,"))
        XCTAssertTrue(sheet.contains("remembered: view.lastMainBranch?.branch)"))
        XCTAssertTrue(sheet.contains("notice = await store.updateIntegration(RunSettings.mainBranchWrite(view, to: name))"),
                      "a pick is written at once, and a refusal says Couldn't do that")
        let option = try slice(view, from: "private func lineOption(", to: "private func coordinatorSetting(")
        XCTAssertTrue(option.contains("store.updateIntegration(RunSettings.lineWrite(view, to: line))"))
        // Every project is Automatic (docs/mocks/all-projects-automatic ①): the Coordinator row is its
        // sentence, with no switch and nothing to write.
        let coordinatorRow = try slice(view, from: "private func coordinatorSetting(", to: "private func atMostSetting(")
        XCTAssertTrue(coordinatorRow.contains("Text(RunSettings.coordinator)"))
        XCTAssertTrue(coordinatorRow.contains("RunSettings.automaticHint("))
        XCTAssertFalse(coordinatorRow.contains("Toggle("), "no switch")
        XCTAssertFalse(coordinatorRow.contains("updateAuthorization"), "and no write")
        let atMost = try slice(view, from: "private func atMostSetting(", to: "private func mergeCheckSetting(")
        XCTAssertTrue(atMost.contains("Stepper(RunSettings.atMost"))
        XCTAssertTrue(atMost.contains("store.stepConcurrency(to: next)"))
        let check = try slice(view, from: "private func mergeCheckSetting(", to: "private func escalationSetting(")
        XCTAssertTrue(check.contains("RunSettings.mergeCheckMissing(onLine: view.line,"))
        XCTAssertTrue(check.contains("pageSheet = .mergeCheck"))
        // Its editor keeps a refused save on the sheet — the door's words under the command as typed —
        // and closes only on one that went through: an alert raised on the page while the sheet went
        // down would be lost with it.
        let editor = try slice(view, from: "private struct MergeCheckEditor: View {", to: "private extension View {")
        XCTAssertTrue(editor.contains("if let refused {"))
        let save = try slice(editor, from: "private func save() {", to: "\n    }\n")
        XCTAssertTrue(save.contains("if let failure = await store.updateIntegration(write) {"))
        XCTAssertFalse(try slice(save, from: "if let failure", to: "} else {").contains("dismiss()"),
                       "a refused save keeps the sheet up")
        XCTAssertTrue(save.components(separatedBy: "} else {").last?.contains("dismiss()") == true)
        let escalate = try slice(view, from: "private func escalationSetting(", to: "private func pauseSetting(")
        XCTAssertTrue(escalate.contains(".pickerStyle(.menu)"))
        XCTAssertTrue(escalate.contains("RunSettings.escalationOptions(current: seconds)"))
        XCTAssertTrue(escalate.contains("store.updateIntegration(RunSettings.escalationWrite(view, to: next))"))
        let pause = try slice(view, from: "private func pauseSetting(", to: "private func goalSection(")
        XCTAssertTrue(pause.contains("Button(paused ? RunSettings.resume : RunSettings.pause)"))
        XCTAssertTrue(pause.contains("store.setPaused(!paused)"))
        XCTAssertTrue(pause.contains("RunSettings.pauseFootnote(pausedAt: document.pausedAt, now: now, main: main)"),
                      "and what a pause stops is merges into the main branch the project stands on")

        // The writes: the integration door, now written from this client too, and the project's own
        // with the concurrency limit only — every project is Automatic.
        let model = code(try appSource("ProjectsModel.swift"))
        XCTAssertTrue(model.contains("api.updateProjectAuthorization("))
        XCTAssertTrue(model.contains("UpdateProjectAuthorizationRequest(maxConcurrentTasks: maxConcurrentTasks,"))
        XCTAssertTrue(model.contains("api.updateProjectIntegration(self.projectID, body)"))
        XCTAssertTrue(model.contains("api.pauseProject(self.projectID)"))
        XCTAssertTrue(model.contains("api.resumeProject(self.projectID)"))
        XCTAssertFalse(model.contains("coordinatorEnabled:"), "no switch is written")
        XCTAssertFalse(model.contains("automatic:"), "no switch is written")
    }

    func testAnOwnerItemOpensItsCardInTheCoordinatorConversation() throws {
        let app = code(try appSource("AppModel.swift"))
        let open = try slice(app, from: "func openProjectCoordinator(", to: "\n    }\n")
        XCTAssertTrue(open.contains(".focus(ownerItem: item)"),
                      "a press on an owner item lands on its card, the way the needs-you banner's does")
        XCTAssertTrue(open.contains("show(.console(sessionID: id, origin: .list), agent: agent)"))

        // A project page a phone opened over this conversation goes back down to it, card focused
        // first: putting the conversation on top again stacked a second copy of it over the first.
        let focus = try XCTUnwrap(open.range(of: ".focus(ownerItem: item)"))
        let back = try XCTUnwrap(open.range(of: "if nav.returnToConsole(id) { return }"),
                                 "the coordinator door goes back to the conversation under the page")
        let show = try XCTUnwrap(open.range(of: "show(.console(sessionID: id, origin: .list), agent: agent)"))
        XCTAssertTrue(focus.lowerBound < back.lowerBound && back.lowerBound < show.lowerBound,
                      "focus the card, go back if the conversation is right there, open it otherwise")
    }

    /// iOS 27 can abort while the concurrency runtime tears down several sibling async-let result
    /// buffers. Project pages keep their reads concurrent with explicit task handles instead.
    func testProjectDetailLoadAvoidsAsyncLets() throws {
        let model = code(try appSource("ProjectsModel.swift"))
        let load = try slice(model, from: "func load(refreshGraph:",
                            to: "private func refreshedTaskWindow")
        XCTAssertFalse(load.contains("async let"), "project detail reads must avoid async-let teardown")
        XCTAssertTrue(load.contains("let documentRead = Task"),
                      "project detail reads remain concurrent")
    }

    /// The Work overview's landing is the same card the sessions page draws (owner decision
    /// 2026-10-11, docs/mocks/project-landing-card): a press opens the jobs it counts
    /// (docs/mocks/landing-jobs-sheet) on a server that lists them, through the page's own sheet
    /// rather than one its clock would redraw, and a server that lists none draws the card as a
    /// read. A task opens over the page once the sheet is down, as the page's rows open theirs, and
    /// a Retry goes through the page's store, which reads it again.
    ///
    /// Since 2026-10-19 (owner decision) it draws every job in flight — a merge job included, as
    /// web and Android do — because this page has no merge card to hand that job to.
    func testTheLandingRowOpensTheJobsInFlightOverTheProjectPage() throws {
        let view = code(try appSource("Views/ProjectsView.swift"))
        let row = try slice(view, from: "private func landingRow(_ store: ProjectDetailModel) -> some View {",
                            to: "\n    }\n")
        XCTAssertTrue(row.contains("if let card = ProjectPage.landingCard(integration, now: context.date,"))
        XCTAssertFalse(row.contains("ProjectMergeCard.taskLandingCard"),
                       "a merge job in flight is drawn here too, not hidden behind the merge card")
        XCTAssertTrue(row.contains("onOpenJobs: integration.inFlightJobs == nil ? nil : { pageSheet = .landingJobs },"))
        XCTAssertTrue(row.contains("onOpenProject: nil,"),
                      "on the project's own page a card with no list to open is a read")
        XCTAssertTrue(row.contains("retry: { jobID in try await store.retryIntegrationJob(jobID) },"))
        XCTAssertTrue(row.contains("skipCheck: { taskID in try await store.skipLandingCheck(taskID) })"),
                      "the card's skip goes through the page's own store, which reads the page again")
        XCTAssertFalse(row.contains(".sheet("), "the card redraws every second; the sheet is the page's")
        let kinds = try slice(view, from: "private enum ProjectPageSheet: String, Identifiable {", to: "\n}\n")
        XCTAssertTrue(kinds.contains("case landingJobs"))
        let sheet = try slice(view, from: "case .landingJobs:", to: "\n                }\n")
        for part in ["ProjectLandingJobsSheet(",
                     "ProjectPage.landingJobLines($0, now: now, updatedAt: store.integrationReadAt,",
                     "refreshFailed: store.integrationReadFailed)",
                     "retry: { jobID in try await store.retryIntegrationJob(jobID) },",
                     "openTask(taskID)"] {
            XCTAssertTrue(sheet.contains(part), "the jobs sheet keeps `\(part)`")
        }
        let close = try XCTUnwrap(sheet.range(of: "pageSheet = nil"))
        let open = try XCTUnwrap(sheet.range(of: "openTask(taskID)"))
        XCTAssertLessThan(close.lowerBound, open.lowerBound, "the sheet goes down before the task opens")

        let model = code(try appSource("ProjectsModel.swift"))
        let retry = try slice(model, from: "func retryIntegrationJob(_ jobID: String) async throws {", to: "\n    }")
        let write = try XCTUnwrap(retry.range(of: "integration = try await api.retryIntegrationJob(projectID, jobID: jobID)"))
        let reload = try XCTUnwrap(retry.range(of: "await load()"))
        XCTAssertLessThan(write.lowerBound, reload.lowerBound, "the page reads again once the Retry went through")
        XCTAssertFalse(retry.contains("busy"), "a Retry is the job row's press, not one that stops the page's")

        // The sheet: the row itself per job, its own one-second clock, Retry where the server
        // offers it, and a refusal said under its row.
        let jobs = code(try appSource("Views/ProjectLandingJobsSheet.swift"))
        for part in ["TimelineView(.periodic(from: .now, by: 1)) { context in", "let rows = lines(context.date)",
                     "ProjectPage.landingJobsTitle(", ".keyboardShortcut(.cancelAction)",
                     "ProjectLandingHead(title: row.line.word, head: row.line.head, running: row.line.running,",
                     "if let what = row.line.what {", "if let taskID = row.taskId {",
                     "Button { openTask(taskID) } label: {", "if row.retryable {",
                     "Text(ProjectPage.landingRetry)", ".font(.orbitLabel.weight(.semibold))",
                     ".buttonStyle(.bordered)", ".buttonBorderShape(.capsule)", ".controlSize(.small)",
                     ".disabled(retrying.contains(row.jobId))", "PlatformHaptics.tap()",
                     "var reason = APIClient.failureReason(error)",
                     "while reason.hasSuffix(\".\") { reason.removeLast() }",
                     "failures[jobID] = \"\\(ProjectPage.landingRetryFailed) — \\(reason).\"",
                     ".foregroundStyle(.red)"] {
            XCTAssertTrue(jobs.contains(part), "the jobs sheet keeps `\(part)`")
        }
        let shared = try XCTUnwrap(jobs.range(of: "struct ProjectLandingJobsSheet: View {"))
        let iOS = try XCTUnwrap(jobs.range(of: "#if os(iOS)\n        .presentationDetents([.medium, .large])"))
        XCTAssertLessThan(shared.lowerBound, iOS.lowerBound, "the sheet is the Mac's project page's too")
        XCTAssertTrue(jobs.contains("#else\n        .frame(minWidth: 420, idealWidth: 520, minHeight: 420, idealHeight: 560)"))

        // A job the server judged timed out trades the ring for the warning mark, which never
        // spins — one rule for every landing row, drawn by the head
        // (`testTheHeadsWearTheMergedLinesRowAndCarryNoChevron`).
        let head = code(try appSource("Views/ProjectLandingRow.swift"))
        for part in ["if timedOut {", "Image(systemName: \"exclamationmark.triangle.fill\")",
                     "LandingRing(size: 15, running: running)"] {
            XCTAssertTrue(head.contains(part), "the head keeps `\(part)`")
        }
    }
}
