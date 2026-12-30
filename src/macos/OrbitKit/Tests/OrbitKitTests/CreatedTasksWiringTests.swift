import Foundation
import XCTest

/// SwiftUI doesn't exist on Linux, so nothing here compiles the app shell — CI's `client.yml` does.
/// These hold the "Tasks created here" card's wiring to the source instead: where it stands in the
/// band above the composer, that its poll lives and dies with the console's stream, which events
/// make it read again, that its words are OrbitKit's, and that View all narrows every read of the
/// Tasks page by the session. Each check reads the slice of the file it's about, so a match
/// somewhere else can't pass it.
final class CreatedTasksWiringTests: XCTestCase {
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

    /// Background processes → Tasks created here → the branch bar: the session's output, tasks
    /// beside code, in the order the web stacks them.
    func testTheCardStandsBetweenTheBackgroundTrayAndTheBranchBar() throws {
        let band = code(try slice(source("Views/Console/ConsoleView.swift"),
                                  from: "ComposerBand {", to: "ComposerView(console: console)"))
        let tray = try XCTUnwrap(band.range(of: "BackgroundTrayView(procs: console.state.backgroundProcesses"))
        let card = try XCTUnwrap(band.range(of: "CreatedTasksCard(console: console)"))
        let bar = try XCTUnwrap(band.range(of: "WorktreeBar(console: console)"))
        XCTAssertLessThan(tray.lowerBound, card.lowerBound)
        XCTAssertLessThan(card.lowerBound, bar.lowerBound)
    }

    /// Read on focus and polled from the console's focus state, like the branch bar — not from a
    /// `.task` on the card, which a pushed iPhone console can freeze.
    func testThePollLivesAndDiesWithTheConsolesStream() throws {
        let console = code(try source("ConsoleModel.swift"))
        let start = try slice(console, from: "func startStreaming() {", to: "\n    }")
        XCTAssertTrue(start.contains("await self?.createdTasks.startPolling()"))
        let stop = try slice(console, from: "func stopStreaming() {", to: "\n    }")
        XCTAssertTrue(stop.contains("createdTasksPollTask?.cancel()"))
        XCTAssertEqual(console.components(separatedBy: "self.createdTasks = CreatedTasksModel(").count - 1,
                       2, "both consoles build the card's model: the live one and the (inert) draft")
        let card = code(try source("Views/CreatedTasksCard.swift"))
        XCTAssertFalse(card.contains(".task {") || card.contains(".task(id:"),
                       "the card reads what the model polls; it runs no loop of its own")
    }

    /// A reconnect (no replay on the stream), a task event (maybe a task this session just made) and a
    /// run starting or settling on a task the card draws all make the focused card read again.
    func testTaskEventsAndReconnectsMakeTheFocusedCardReadAgain() throws {
        let app = code(try source("AppModel.swift"))
        XCTAssertTrue(try slice(app, from: "private func alignOnScreenAfterConnect() async {", to: "\n    }\n")
            .contains("nudgeCreatedTasks()"))
        XCTAssertTrue(try slice(app, from: "case .tasks:\n", to: "case .taskLists:")
            .contains("nudgeCreatedTasks()"))
        XCTAssertTrue(try slice(app, from: "case .sessionRow:", to: "case .approvalRow:")
            .contains("nudgeCreatedTasks(taskID: taskID)"))

        let nudge = code(try slice(source("CreatedTasksModel.swift"),
                                   from: "func nudgeCreatedTasks(", to: "\n    }"))
        XCTAssertTrue(nudge.contains("focusedConsoleSessionID"), "only the card on screen reads again")
        XCTAssertTrue(nudge.contains("draws(taskID: taskID)"),
                      "a run on a task the card doesn't draw can't change it")
    }

    /// Every word on the card and on the Tasks page's chip is `SessionCreatedTasksCopy`'s, which
    /// `SessionCreatedTasksCopyParityTests` holds to the fixture the browser is proved against.
    func testTheWordsAreOrbitKits() throws {
        let card = code(try source("Views/CreatedTasksCard.swift"))
        for word in ["Tasks created here", "View all in Tasks", "Open project ›", "Replaces ", " running", " done",
                     " failed", "elsewhere"] {
            XCTAssertFalse(card.contains("\"\(word)") || card.contains("\(word)\""),
                           "the card spells \(word.debugDescription) itself")
        }
        // In the reader's language: one `Words(l10n)` set, read for every word.
        for use in ["SessionTaskCard(created: console.createdTasks.snapshot",
                    "private var words: SessionCreatedTasksCopy.Words { SessionCreatedTasksCopy.Words(l10n) }",
                    "Text(words.title)", "return words.elsewhere", "card.band(l10n: l10n)", "band.failedPart",
                    "words.replaces(", "SessionCreatedTasksCopy.separator"] {
            XCTAssertTrue(card.contains(use), "the card no longer reads \(use)")
        }
        let chip = code(try slice(source("Views/TasksView.swift"),
                                  from: "private func creatorChip(", to: "\n    }"))
        XCTAssertTrue(chip.contains("SessionCreatedTasksCopy.Words(l10n).createdIn(creator.sessionTitle)"))
        XCTAssertTrue(chip.contains("tasks.clearCreatorFilter()"), "the chip is removable")
    }

    /// Folded, a running task is the spinner alone, the Agents row's running mark, so the three band rows'
    /// spinners stand in one column; every other state keeps its pill, and the opened list keeps them all.
    func testTheFoldedLineDrawsARunningTaskAsTheSpinnerAlone() throws {
        let card = try source("Views/CreatedTasksCard.swift")
        let header = code(try slice(card, from: "private func header(", to: "\n    }\n"))
        XCTAssertEqual(header.components(separatedBy: "trailing(").count - 1, 2, "both the one-task and the band line")
        XCTAssertFalse(header.contains("TaskStatusPill("), "the folded line draws its pill through trailing(_:)")
        let trailing = code(try slice(card, from: "private func trailing(", to: "\n    }\n"))
        let running = try XCTUnwrap(trailing.range(of: "if pill.kind == .running {"))
        let spinner = try XCTUnwrap(trailing.range(of: "SpinnerGlyph(color: .accentColor)"))
        let pill = try XCTUnwrap(trailing.range(of: "TaskStatusPill(pill: pill)"))
        XCTAssertLessThan(running.lowerBound, spinner.lowerBound)
        XCTAssertLessThan(spinner.lowerBound, pill.lowerBound, "the pill is the else branch")
        let agents = code(try slice(source("Views/Console/AgentBlockViews.swift"),
                                    from: "struct AgentsBandRow: View {", to: "\n}\n"))
        XCTAssertTrue(agents.contains("SpinnerGlyph(color: .accentColor)"), "the Agents row's mark changed; match it")
        let list = code(try slice(card, from: "private func taskRow(", to: "\n    }\n"))
        XCTAssertTrue(list.contains("TaskStatusPill(pill: pill)"), "the opened list keeps every pill")
    }

    /// View all narrows the page, its tab counts and the rows events fold in — the same scope on every
    /// read, so no read of the whole account can land in the session's page. The prerequisite picker
    /// and the drawer's No-list count are not the page and stay unscoped.
    func testViewAllNarrowsEveryReadOfThePage() throws {
        let model = code(try source("TasksModel.swift"))
        let scoped = "creatorSessionId: creatorFilter?.sessionID"
        for (start, end) in [("func load(refreshCounts:", "private func scheduleCountsRefresh("),
                             ("func loadMore() async {", "func loadNavigation() async {"),
                             ("private func reconcileFirstPageRows(", "func loadDetail(")] {
            XCTAssertTrue(try slice(model, from: start, to: end).contains(scoped), "\(start) reads unscoped")
        }
        let counts = try slice(model, from: "private func scheduleCountsRefresh(", to: "func loadMore() async {")
        XCTAssertTrue(counts.contains("taskCounts(listId: listID, creatorSessionId: creatorID,"))
        XCTAssertTrue(counts.contains("let key = countsScope"), "counts are keyed by both scopes")
        XCTAssertTrue(try slice(model, from: "private func applyChangedTask(", to: "\n    }")
            .contains("creatorSessionID: creatorFilter?.sessionID"))
        XCTAssertFalse(try slice(model, from: "func loadNavigation() async {", to: "\n    }")
            .contains("creatorSessionId"))
        XCTAssertFalse(try slice(model, from: "func loadDependencyCandidates(", to: "\n    }")
            .contains("creatorSessionId"))

        let viewAll = code(try slice(source("CreatedTasksModel.swift"),
                                     from: "func showTasksCreated(", to: "\n    }"))
        XCTAssertTrue(viewAll.contains("selectedSection = .tasks"))
        XCTAssertTrue(viewAll.contains("tasks?.showCreated(in:"))
    }

    /// On a phone the card's task rows open over the console, on its own stack, so the back swipe
    /// returns to the conversation. A move to the Tasks or Projects section left the swipe that
    /// section's list (the owner's report,
    /// 2026-09-25). On a wide shell a row opens its task beside the conversation, as the web's row
    /// does, through the same door as every other task link in a conversation; the view says which.
    func testOnAPhoneTheCardsTaskRowsOpenOverTheConsole() throws {
        let card = code(try source("Views/CreatedTasksCard.swift"))
        XCTAssertTrue(card.contains("app.openFromConversation(.task(row.id), overConsole: overConsole, overPage: overPage)"),
                      "a row opens its task over the console on a phone, beside the conversation on a wide shell")
        XCTAssertFalse(card.contains("app.route(to: .task("), "never a move to the Tasks section")
        XCTAssertTrue(card.contains("@Environment(\\.opensPagesOverConsole) private var overConsole"),
                      "and the console's environment is what says so, not a width read of the card's own")
        XCTAssertTrue(card.contains("@Environment(\\.opensTasksOverPage) private var overPage"),
                      "and the shell's environment says when it is wide")

        // The Agents stack renders what a console opens over itself; otherwise the push is a blank page.
        let agents = code(try slice(try source("Views/CompactShell.swift"),
                                    from: "case .agents:", to: "// PROJECTS"))
        XCTAssertTrue(agents.contains(".environment(\\.opensPagesOverConsole, true)"),
                      "the phone's stack is the one place that tells its console to push")
        XCTAssertTrue(agents.contains("case .taskDetail(let taskID):       TaskDetailPage(taskID: taskID)"))
        XCTAssertTrue(agents.contains("case .projectDetail(let projectID, _): ProjectDetailView(projectID: projectID)"))
        XCTAssertTrue(agents.contains("case .createdTasks(let sessionID):  CreatedTasksPage(sessionID: sessionID)"))

        // The View all page reads every task the session created, fifty at a time, and a row opens
        // its task on the same stack.
        let page = code(try slice(try source("Views/CreatedTasksPage.swift"),
                                  from: "struct CreatedTasksPage: View {", to: "\n}"))
        XCTAssertTrue(page.contains("app.push(.taskDetail(taskID: task.id))"))
        let read = code(try slice(try source("AppModel.swift"),
                                  from: "func tasksCreated(inSession sessionID: String", to: "\n    }"))
        XCTAssertTrue(read.contains("creatorSessionId: sessionID"))
    }

    /// The same rule for every other door out of a conversation (the owner, 2026-09-25: "change them
    /// to the same behaviour"): a link in the transcript — as prose or as a card — and the Watching
    /// card's target rows all hand the console's answer to the model, which pushes a task or another
    /// session over the console on a phone.
    ///
    /// Updated for the owner's 2026-11-12 decision: a task link on a wide shell opens over the page
    /// it was pressed on instead of switching sections, so the door has a second answer (`overPage`)
    /// that only a wide shell sets. The phone's push is unchanged.
    func testEveryDoorOutOfAConversationPushesOverItOnAPhone() throws {
        let app = code(try source("AppModel.swift"))
        let opener = try slice(app, from: "func openFromConversation(_ route: Route, overConsole: Bool, overPage: Bool = false) {",
                               to: "\n    }")
        XCTAssertTrue(opener.contains("if case .task(let id) = route, overPage { return openTaskOverPage(id) }"),
                      "a task on a wide shell opens over the page it was pressed on")
        XCTAssertTrue(opener.contains("route(to: route)"),
                      "off a phone's conversation and off a task link nothing changes: it is a route")
        XCTAssertTrue(opener.contains("case .task(let id):    push(.taskDetail(taskID: id))"))
        XCTAssertTrue(opener.contains("case .session(let id): pushConsole(id)"))
        let pushConsole = try slice(app, from: "func pushConsole(_ id: String) {", to: "\n    }")
        XCTAssertTrue(pushConsole.contains("push(.console(sessionID: id, origin: .conversation))"),
                      "another conversation goes on top of this one, not in its place")
        XCTAssertTrue(pushConsole.contains("refreshUnlistedSession(id, adoptingAgent: false)"),
                      "and the list under both conversations keeps its agent")

        let prose = code(try source("Views/Console/SelectableText.swift"))
        XCTAssertTrue(prose.contains("context.coordinator.opensOverConsole = context.environment.opensPagesOverConsole"))
        XCTAssertTrue(prose.contains("context.coordinator.opensOverPage = context.environment.opensTasksOverPage"))
        XCTAssertTrue(prose.contains("self.app?.openFromConversation(route, overConsole: self.opensOverConsole,"))
        XCTAssertTrue(prose.contains("overPage: self.opensOverPage)"))
        XCTAssertTrue(prose.contains("self.app?.openOrbitLink(url, overConsole: self.opensOverConsole,"))
        XCTAssertTrue(code(try source("Views/OrbitLinkCardView.swift"))
            .contains("app.open(cards.destination(for: ref), overConsole: overConsole, overPage: overPage)"))

        // A project's page — from a project link, or a coordinator conversation's ⋯ menu — goes over
        // the conversation on a phone and to the Projects section on the wide shells (the owner,
        // 2026-09-26: there was no way from a coordinator conversation to its project's page; the
        // title that opened it too left the nav bar on 2026-10-15). Only tasks changed on 2026-11-12.
        let project = try slice(app, from: "func openProjectFromConversation(_ id: String, overConsole: Bool) {",
                                to: "\n    }")
        XCTAssertTrue(project.contains("guard overConsole else { return openProject(id) }"),
                      "off a phone's conversation it opens where a drawer row does")
        XCTAssertTrue(project.contains("push(.projectDetail(projectID: id))"),
                      "on a phone, on top of the conversation it was opened from")
        let console = code(try source("Views/Console/ConsoleView.swift"))
        XCTAssertTrue(console.contains("@Environment(\\.opensPagesOverConsole) private var opensPagesOverConsole"))
        let menu = try slice(console, from: "private func sessionMenu(", to: ".orbitConfirmation(")
        XCTAssertTrue(menu.contains("} else if let projectID = session.projectId {"),
                      "a coordinator conversation's menu is a door to its project…")
        XCTAssertTrue(menu.contains("OrbitMenuAction(l10n.t(OrbitL10n.Sessions.projectOpenProject), systemImage: \"arrow.up.right\")"))
        XCTAssertTrue(menu.contains("appModel.openProjectFromConversation(projectID, overConsole: opensPagesOverConsole)"),
                      "…through the same door a project link takes")

        let watching = code(try source("Views/WatchingCard.swift"))
        XCTAssertTrue(watching.contains("model.openFromConversation(destination, overConsole: overConsole, overPage: overPage)"),
                      "a watch's target opens over the conversation")
    }

    /// An open card in the band never draws as a header with no visible rows (the
    /// owner's report, 2026-09-25: the Watching strip opened above an open Tasks created here card
    /// took the band's whole share and left the card's rows at no height). The strip's facts are
    /// capped and scroll inside; each list keeps two rows however little room is left.
    func testAnOpenCardKeepsItsRowsWhenAnotherOpensAboveIt() throws {
        let card = code(try source("Views/CreatedTasksCard.swift"))
        XCTAssertTrue(card.contains(".frame(minHeight: Self.listFloor(items),"), "the list keeps the floor")
        let watching = code(try source("Views/WatchingCard.swift"))
        XCTAssertTrue(watching.contains(".frame(minHeight: min(height, Self.listFloor), maxHeight: min(height, Self.listCap))"),
                      "the strip's list scrolls inside past a cap, above a floor")
        // A choice between bare rows and a capped list is measured as one and drawn as the other in the
        // floating band, which left a blank strip under the composer (2026-12-30).
        for view in [card, watching] { XCTAssertFalse(view.contains("ViewThatFits(in: .vertical)")) }
        XCTAssertTrue(code(try source("Views/WorktreeBar.swift"))
            .contains(".frame(minHeight: CGFloat(min(procs.count, 2)) * 28,"),
                      "and the Background processes list keeps its floor too")
    }

    /// `CreatedTasksCard` must read `console.createdTasks.snapshot` and `app.watches` directly in
    /// `body` — outside `TimelineView` — so SwiftUI Observation invalidates the instant the snapshot
    /// arrives instead of delaying until the 30s timeline tick. And `TimelineView` is only mounted
    /// when this session actually has live watches.
    func testTheTasksCardObservesSnapshotOutsideTimelineView() throws {
        let card = code(try source("Views/CreatedTasksCard.swift"))
        let body = try slice(card, from: "var body: some View {", to: "\n    }\n")
        let timeline = try XCTUnwrap(body.range(of: "TimelineView(.periodic(from: .now, by: 30))"))
        let beforeTimeline = String(body[..<timeline.lowerBound])
        XCTAssertTrue(beforeTimeline.contains("console.createdTasks.snapshot"),
                      "body must read createdTasks.snapshot before TimelineView so Observation tracks it")
        XCTAssertTrue(beforeTimeline.contains("app.watches?.summary(for: console.sessionID)"),
                      "body must read watches summary before TimelineView")
        XCTAssertTrue(beforeTimeline.contains("if let summary {"),
                      "TimelineView is only mounted when the session has live watches")
    }

    /// The Agents band must load on focus even when a long session's `delegate` calls scrolled above
    /// the loaded tail page, must never wipe `subagentRuns` just because the loaded window holds no
    /// delegate calls, and must refresh on reconnect alongside any missing/failed Tasks snapshot.
    func testAgentsBandLoadsOnFocusWithoutRequiringTailDelegates() throws {
        let console = code(try source("ConsoleModel.swift"))
        let start = try slice(console, from: "func startStreaming() {", to: "\n    }")
        XCTAssertTrue(start.contains("refreshSubagentRunsOnFocus()"),
                      "focusing a console must fetch sessionSubagents even when the tail holds no delegate calls")
        let stop = try slice(console, from: "func stopStreaming() {", to: "\n    }")
        XCTAssertTrue(stop.contains("subagentRunsFetch?.cancel()"))
        let refresh = try slice(console, from: "private func refreshSubagentRunsIfNeeded() {", to: "\n    }")
        XCTAssertFalse(refresh.contains("subagentRuns = [:]"),
                       "an empty tail window must not wipe subagentRuns loaded for earlier turns")
        let reconnect = try slice(console, from: "if isReconnect {", to: "\n            }")
        XCTAssertTrue(reconnect.contains("refreshSubagentRunsOnReconnect()"))
        XCTAssertTrue(reconnect.contains("refreshCreatedTasksOnReconnect()"))
    }
}
