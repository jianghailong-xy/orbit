import Foundation
import XCTest
@testable import OrbitKit

/// The phone's way into a project's sessions (owner 2026-11-11, docs/mocks/project-sessions-column
/// board 5): a project row opens the coordinator's conversation; the coordinator's and every
/// member's navigation bar carries the project sessions button; a member picked in the sheet takes
/// the conversation's place, so Back returns to the list.
final class SessionProjectSheetTests: XCTestCase {
    private func session(_ id: String, project: String? = "p1", role: SessionProjectMembership.Role = .task,
                         kind: String? = nil) -> Session {
        Session(id: id, title: id, status: .awaitingInput, lifecycleState: .open,
                agentId: "w1", assignedRunnerId: nil, pendingApprovals: 0, branch: nil, updatedAt: nil,
                createdAt: "2026-11-11T08:00:00Z",
                projectMembership: project.map {
                    SessionProjectMembership(projectId: $0, projectTitle: "Search index",
                                             projectStatus: .open, role: role)
                },
                sessionKind: kind)
    }

    private func row(coordinator: Session?, target: SessionProjectRow.Target,
                     line: SessionLine = SessionLine(text: "", tone: .preview),
                     members: [Session] = []) -> SessionProjectRow {
        SessionProjectRow(projectId: "p1", title: "Search index", status: .open, members: members,
                          sessionCount: 11, coordinator: coordinator, folderId: nil, pinnedAt: nil,
                          lastTurnAt: nil, createdAt: nil, needsYou: false, running: false,
                          indicator: nil, line: line, target: target,
                          taskCounts: nil, runningCount: 0, started: true, pause: nil)
    }

    private let waitingLine = SessionLine(text: "Waiting on you · GitHub workspaces P0", tone: .approval)

    // MARK: the row's tap

    func testARowTapOpensTheCoordinatorsConversation() {
        let coordinator = session("C1", role: .coordinator)
        XCTAssertEqual(SessionProjectSheet.rowTap(row(coordinator: coordinator, target: .project("p1"))),
                       .coordinator(coordinator))
    }

    /// A member leading the row with anything but the approval tone (its preview) is the menu's
    /// Open Session, not the tap's.
    func testARowTapOpensTheCoordinatorWhenAMemberLeadsTheRowWithoutWaiting() {
        let coordinator = session("C1", role: .coordinator)
        let member = session("T7")
        XCTAssertEqual(SessionProjectSheet.rowTap(row(coordinator: coordinator, target: .session("T7"),
                                                      members: [coordinator, member])),
                       .coordinator(coordinator))
    }

    // MARK: the row's tap when a member is waiting on you (owner 2026-11-14)

    /// "Waiting on you · <member>": the tap opens that member, where the card is.
    func testARowWhoseLineSaysAMemberIsWaitingOpensThatMember() {
        let coordinator = session("C1", role: .coordinator)
        let member = session("T7")
        let waiting = row(coordinator: coordinator, target: .session("T7"), line: waitingLine,
                          members: [coordinator, member])
        XCTAssertEqual(SessionProjectSheet.rowTap(waiting), .waitingMember(member))
        XCTAssertEqual(SessionProjectSheet.desktopRowTap(waiting), .waiting(member),
                       "a column shell opens the waiting member too")
    }

    /// The waiting member may be one the row's line was read from without being listed here (the
    /// project page's members, `contentSessions`): it is found among the sessions the app holds.
    func testAWaitingMemberNotListedUnderTheRowIsFoundAmongTheHeldSessions() {
        let coordinator = session("C1", role: .coordinator)
        let remote = session("T9")
        let waiting = row(coordinator: coordinator, target: .session("T9"), line: waitingLine,
                          members: [coordinator])
        XCTAssertEqual(SessionProjectSheet.rowTap(waiting, held: [session("other"), remote]), .waitingMember(remote))
        XCTAssertEqual(SessionProjectSheet.rowTap(waiting, held: []), .coordinator(coordinator),
                       "a member the app does not hold leaves the tap with the coordinator")
        XCTAssertEqual(SessionProjectSheet.desktopRowTap(waiting, held: []), .coordinator(coordinator),
                       "a column shell opens the coordinator then too")
    }

    /// The coordinator itself waiting on you: its conversation, as before.
    func testARowWhoseCoordinatorIsWaitingOpensTheCoordinator() {
        let coordinator = session("C1", role: .coordinator)
        let waiting = row(coordinator: coordinator, target: .session("C1"), line: waitingLine,
                          members: [coordinator])
        XCTAssertEqual(SessionProjectSheet.rowTap(waiting), .coordinator(coordinator))
        XCTAssertEqual(SessionProjectSheet.desktopRowTap(waiting), .waiting(coordinator),
                       "a column shell opens the coordinator at its waiting card")
    }

    /// Running, landing, the coordinator handling something, idle: the coordinator, on a phone and
    /// in a column shell alike, whichever session the row's line was read from.
    func testEveryOtherLineOpensTheCoordinator() {
        let coordinator = session("C1", role: .coordinator)
        let member = session("T7")
        let lines: [(SessionLine, SessionProjectRow.Target)] = [
            (SessionLine(text: "Running Bash…", tone: .running), .session("C1")),
            (SessionLine(text: "Running Read…", tone: .running), .session("T7")),
            (SessionLine(text: "Landing · 2 jobs", tone: .queued), .session("C1")),
            (SessionLine(text: "Landing · timed out", tone: .warning), .project("p1")),
            (SessionLine(text: "Handling a question · 3m", tone: .running), .session("C1")),
            (SessionLine(text: "Last reply", tone: .preview), .session("C1")),
            (SessionLine(text: "With its reviewer", tone: .review), .session("T7")),
        ]
        for (line, target) in lines {
            let other = row(coordinator: coordinator, target: target, line: line, members: [coordinator, member])
            XCTAssertEqual(SessionProjectSheet.rowTap(other, held: [member]), .coordinator(coordinator), line.text)
            XCTAssertEqual(SessionProjectSheet.desktopRowTap(other, held: [member]), .coordinator(coordinator), line.text)
        }
    }

    /// Pushed the way the coordinator is: Back returns to the list, and the member's own navigation
    /// bar carries the project button that brings the coordinator back.
    func testTheWaitingMemberIsPushedOverTheListAndCarriesTheProjectButton() {
        var nav = NavState(section: .agents)
        let member = session("T7")
        guard case .waitingMember(let opened) = SessionProjectSheet.rowTap(
            row(coordinator: session("C1", role: .coordinator), target: .session("T7"), line: waitingLine,
                members: [member])) else {
            return XCTFail("the row opens its waiting member")
        }

        nav.push(.console(sessionID: opened.id, origin: .list))

        XCTAssertEqual(nav.path, [.console(sessionID: "T7", origin: .list)])
        XCTAssertEqual(SessionProjectSheet.projectID(of: opened), "p1")
        nav.pop()
        XCTAssertTrue(nav.sectionAtRoot, "Back returns to the session list")
    }

    /// A column shell (`AppModel.openWaitingMember(push: false)`): the project's page in the session
    /// column, and the member's conversation selected beside it — over a conversation the detail
    /// pane was already showing, or onto an empty one.
    func testAColumnShellSelectsTheWaitingMemberBesideTheProjectsPage() {
        let address = SessionProjectAddress(projectID: "p1", agentID: "w1", view: .open)
        for start in [[NavNode](), [.console(sessionID: "other", origin: .list)]] {
            var nav = NavState(section: .agents)
            nav.path = start
            nav.enterProjectSessions(address)
            nav.selectConsole(.console(sessionID: "T7", origin: .list))
            XCTAssertEqual(nav.path, [.sessionProject(address, asDestination: false),
                                      .console(sessionID: "T7", origin: .list)], "\(start)")
            XCTAssertEqual(nav.projectSessionsColumn, address)
            XCTAssertEqual(nav.focusedConsoleSessionID, "T7")
        }
    }

    // MARK: where the waiting member's conversation opens

    func testTheConversationOpensAtTheFirstDrawnRowThatIsWaiting() {
        let approval = PendingApproval(id: "a1", kind: .question, toolName: "AskUserQuestion", input: nil)
        let older = DeliveredDecisionCard(kind: .ownerRequest(requestID: "r-older"))
        let newer = DeliveredDecisionCard(kind: .ownerRequest(requestID: "r-newer"))
        let answered = DeliveredDecisionCard(kind: .ownerRequest(requestID: "r-answered"))
        let open = [BelowRow(rowID: older.id, isQuestion: false), BelowRow(rowID: newer.id, isQuestion: false)]
        let rows: [TranscriptRow] = [.decisionCard(answered), .decisionCard(older), .decisionCard(newer),
                                     .approval(approval), .bottom]
        XCTAssertEqual(SessionProjectSheet.waitingCardRowID(rows: rows, openCards: open), older.id,
                       "the first open card, not a card that is no longer asking")
        XCTAssertEqual(SessionProjectSheet.waitingCardRowID(rows: [.decisionCard(answered), .approval(approval), .bottom],
                                                            openCards: open),
                       "approval-a1", "a pending approval, as the transcript draws it")
    }

    /// A landing card is drawn under its own `landing_submit_candidate` call, so that call's row is the card's.
    func testTheConversationOpensAtALandingCardThatIsWaiting() {
        func call(_ id: String) -> TranscriptItem {
            .toolCall(ToolCard(id: id, name: "mcp__orbit__landing_submit_candidate", input: .object([:]), result: nil, status: .ok))
        }
        XCTAssertEqual(SessionProjectSheet.waitingCardRowID(
            rows: [.item(call("declined")), .item(call("waiting")), .bottom],
            openCards: [BelowRow(rowID: "waiting", isQuestion: false, glyph: .merge)]), "waiting")
    }

    /// A card read before the page it belongs in is not drawn yet (`TranscriptRows.build` drops one it
    /// cannot place): the request waits for the row rather than aiming at nothing.
    func testNothingIsAimedAtUntilTheWaitingCardIsDrawn() {
        let card = DeliveredDecisionCard(kind: .ownerRequest(requestID: "r1"))
        XCTAssertNil(SessionProjectSheet.waitingCardRowID(rows: [.bottom],
                                                          openCards: [BelowRow(rowID: card.id, isQuestion: false)]))
        XCTAssertNil(SessionProjectSheet.waitingCardRowID(rows: [], openCards: []))
    }

    func testARowWhoseCoordinatorIsNotHeldOpensTheSessionsPage() {
        XCTAssertEqual(SessionProjectSheet.rowTap(row(coordinator: nil, target: .project("p1"))), .sessions)
    }

    func testTheRowTapPushesTheCoordinatorOverTheList() {
        var nav = NavState(section: .agents)
        guard case .coordinator(let coordinator) = SessionProjectSheet.rowTap(
            row(coordinator: session("C1", role: .coordinator), target: .project("p1"))) else {
            return XCTFail("the row opens its coordinator")
        }

        nav.push(.console(sessionID: coordinator.id, origin: .list))

        XCTAssertEqual(nav.path, [.console(sessionID: "C1", origin: .list)])
        XCTAssertNil(nav.projectSessionsPage, "no project sessions page is pushed")
        XCTAssertNil(nav.projectSessionsColumn)
        nav.pop()
        XCTAssertTrue(nav.sectionAtRoot, "Back returns to the session list")
    }

    // MARK: the button

    func testTheCoordinatorsConversationCarriesTheButton() {
        XCTAssertEqual(SessionProjectSheet.projectID(of: session("C1", role: .coordinator)), "p1")
    }

    func testEveryMembersConversationCarriesTheButton() {
        for role in [SessionProjectMembership.Role.task, .context, .judgment, .child] {
            XCTAssertEqual(SessionProjectSheet.projectID(of: session("M", role: role)), "p1", "\(role)")
        }
    }

    func testAConversationInNoProjectOrALandingCarriesNone() {
        XCTAssertNil(SessionProjectSheet.projectID(of: session("loose", project: nil)))
        XCTAssertNil(SessionProjectSheet.projectID(of: session("L1", kind: "LANDING")))
        XCTAssertNil(SessionProjectSheet.projectID(of: nil))
    }

    func testTheButtonsWordsAndGlyph() {
        XCTAssertEqual(SessionProjectSheet.buttonLabel, "Project sessions")
        XCTAssertEqual(SessionProjectSheet.glyph, "square.grid.2x2")
    }

    private func completed(_ id: String) -> Session {
        Session(id: id, title: id, status: .awaitingInput, lifecycleState: .completed,
                agentId: "w1", assignedRunnerId: nil, pendingApprovals: 0, branch: nil, updatedAt: nil,
                createdAt: "2026-11-10T08:00:00Z",
                projectMembership: SessionProjectMembership(projectId: "p1", projectTitle: "Search index",
                                                            projectStatus: .open, role: .task))
    }

    /// The page's read: Open and Completed members, landings left out.
    func testTheCountIsThePagesOwnReadOfOpenAndCompletedMembersWithoutLandings() {
        let page = [session("C1", role: .coordinator), session("T1"), completed("T6"), session("L1", kind: "LANDING")]
        XCTAssertEqual(SessionProjectSheet.sessionCount(projectID: "p1", page: ("p1", page), answered: true), 3)
    }

    /// Before the read answers there is no count. The app's lists hold only the Open members, and a
    /// count taken from them would change when the sheet opened (5 → 6 on the simulator, sent back
    /// on revision 1).
    func testNoCountBeforeThePagesReadHasAnswered() {
        let page = [session("C1", role: .coordinator), session("T1")]
        XCTAssertNil(SessionProjectSheet.sessionCount(projectID: "p1", page: ("p1", page), answered: false))
        XCTAssertNil(SessionProjectSheet.sessionCount(projectID: "p1", page: nil, answered: true))
        XCTAssertNil(SessionProjectSheet.sessionCount(projectID: "p1", page: ("p2", [session("x", project: "p2")]),
                                                      answered: true),
                     "another project's page is not this one's count")
    }

    /// The button's count and the page header's ("Project · N sessions") are one read, taken before the
    /// sheet is ever presented: the conversation reads the very address the sheet will open
    /// (`SessionProjectSheet.address`), so opening it changes neither number.
    func testTheButtonsCountEqualsThePageHeadersBeforeTheSheetIsPresented() {
        let coordinator = session("C1", role: .coordinator)
        // The conversation appears: no page is held yet, so it reads a new address from its workspace.
        let address = SessionProjectSheet.address(projectID: "p1", shown: nil, agentID: "w1")
        XCTAssertEqual(address, SessionProjectAddress(projectID: "p1", agentID: "w1", view: .open))
        // The read answers with the Open and the Completed members (and a landing row).
        let read: (projectID: String, sessions: [Session]) =
            (address.projectID, [coordinator, session("T7"), session("T8"), completed("T6"), session("L1", kind: "LANDING")])
        let button = SessionProjectSheet.sessionCount(projectID: SessionProjectSheet.projectID(of: coordinator)!,
                                                      page: read, answered: true)
        XCTAssertEqual(button, 4)
        // The sheet opens on the same address, so its header reads the same state.
        let sheetAddress = SessionProjectSheet.address(projectID: "p1", shown: address, agentID: "w9")
        XCTAssertEqual(sheetAddress, address, "the sheet opens the page the conversation already read")
        let header = SessionProjectSheet.sessionCount(projectID: sheetAddress.projectID, page: read, answered: true)
        XCTAssertEqual(header, button)
        XCTAssertEqual(header.map { SessionProjectCopy.pageSubtitle(sessions: $0) }, "Project · 4 sessions")
    }

    /// A page already held for the project (one a phone pushed, with its Completed view) is the one
    /// the button reads and opens: a second address would drop that page's read.
    func testTheButtonReadsThePageAlreadyHeldForItsProject() {
        let held = SessionProjectAddress(projectID: "p1", agentID: "w2", view: .completed)
        XCTAssertEqual(SessionProjectSheet.address(projectID: "p1", shown: held, agentID: "w1"), held)
        let other = SessionProjectAddress(projectID: "p2", agentID: "w2", view: .open)
        XCTAssertEqual(SessionProjectSheet.address(projectID: "p1", shown: other, agentID: "w1"),
                       SessionProjectAddress(projectID: "p1", agentID: "w1", view: .open))
    }

    // MARK: picking a member in the sheet

    func testAMemberPickedInTheSheetTakesTheCoordinatorsPlace() {
        var nav = NavState(section: .agents)
        nav.push(.console(sessionID: "C1", origin: .list))

        nav.switchConsole(to: .console(sessionID: "T7", origin: .list))

        XCTAssertEqual(nav.path, [.console(sessionID: "T7", origin: .list)])
        XCTAssertEqual(nav.focusedConsoleSessionID, "T7")
        nav.pop()
        XCTAssertTrue(nav.sectionAtRoot, "Back returns to the session list, not to the coordinator")
    }

    func testAMemberPickedOverAMembersConversationReplacesThatOne() {
        var nav = NavState(section: .agents)
        nav.push(.console(sessionID: "C1", origin: .list))
        nav.switchConsole(to: .console(sessionID: "T7", origin: .list))

        nav.switchConsole(to: .console(sessionID: "T8", origin: .list))

        XCTAssertEqual(nav.path, [.console(sessionID: "T8", origin: .list)])
    }

    func testAMemberPickedOverAFoldersCoordinatorReturnsToTheFolder() {
        let folder = SessionFolderAddress(folderID: "f1", agentID: "w1", view: .open)
        var nav = NavState(section: .agents)
        nav.enterFolder(folder)
        nav.push(.console(sessionID: "C1", origin: .list))

        nav.switchConsole(to: .console(sessionID: "T7", origin: .list))

        XCTAssertEqual(nav.path, [.folder(folder), .console(sessionID: "T7", origin: .list)])
        nav.pop()
        XCTAssertEqual(nav.folderPage, folder)
    }

    func testPickingTheConversationAlreadyShowingChangesNothing() {
        var nav = NavState(section: .agents)
        nav.push(.console(sessionID: "C1", origin: .list))

        nav.switchConsole(to: .console(sessionID: "C1", origin: .list))

        XCTAssertEqual(nav.path, [.console(sessionID: "C1", origin: .list)])
    }

    // MARK: macOS desktop project-row tap and right-hand column (web desktop parity)

    func testDesktopRowTapOpensCoordinatorOrWaitingSessionAndFallsBackToColumnOnly() {
        let coordinator = session("C1", role: .coordinator)
        let member = session("T7")
        let remote = session("T9")

        // Ordinary row: opens the coordinator's conversation beside the right-hand column.
        XCTAssertEqual(
            SessionProjectSheet.desktopRowTap(row(coordinator: coordinator, target: .project("p1"),
                                                  members: [coordinator, member])),
            .coordinator(coordinator))

        // Waiting member: opens that member at its waiting card (even when found only in `held`).
        XCTAssertEqual(
            SessionProjectSheet.desktopRowTap(row(coordinator: coordinator, target: .session("T7"),
                                                  line: waitingLine, members: [coordinator, member])),
            .waiting(member))
        XCTAssertEqual(
            SessionProjectSheet.desktopRowTap(row(coordinator: coordinator, target: .session("T9"),
                                                  line: waitingLine, members: [coordinator]),
                                              held: [remote]),
            .waiting(remote))

        // Waiting coordinator: opens the coordinator at its waiting card (matching web openProjectRow).
        XCTAssertEqual(
            SessionProjectSheet.desktopRowTap(row(coordinator: coordinator, target: .session("C1"),
                                                  line: waitingLine, members: [coordinator])),
            .waiting(coordinator))

        // Orphan row with no coordinator held: attaches the right-hand column alone.
        XCTAssertEqual(
            SessionProjectSheet.desktopRowTap(row(coordinator: nil, target: .project("p1"))),
            .columnOnly)
    }

    func testDesktopColumnFollowsSelection() {
        let p1 = SessionProjectAddress(projectID: "p1", agentID: "w1", view: .open)
        let sameMember = session("T1", project: "p1")
        let otherMember = session("T2", project: "p2")
        let loose = session("S1", project: nil)
        let landing = session("L1", project: "p1", kind: "LANDING")

        // Same project keeps the existing address.
        XCTAssertEqual(
            SessionProjectSheet.columnFollowingSelection(current: p1, session: sameMember,
                                                         fallbackAgentID: "w1", view: .open),
            p1)

        // Member of another project switches the column to that project.
        XCTAssertEqual(
            SessionProjectSheet.columnFollowingSelection(current: p1, session: otherMember,
                                                         fallbackAgentID: "w1", view: .open),
            SessionProjectAddress(projectID: "p2", agentID: "w1", view: .open))

        // Plain session or landing closes the column.
        XCTAssertNil(
            SessionProjectSheet.columnFollowingSelection(current: p1, session: loose,
                                                         fallbackAgentID: "w1", view: .open))
        XCTAssertNil(
            SessionProjectSheet.columnFollowingSelection(current: p1, session: landing,
                                                         fallbackAgentID: "w1", view: .open))

        // Unloaded session record keeps the current column until the record arrives.
        XCTAssertEqual(
            SessionProjectSheet.columnFollowingSelection(current: p1, session: nil,
                                                         fallbackAgentID: "w1", view: .open),
            p1)

        // When no column is open, a plain selection leaves it closed.
        XCTAssertNil(
            SessionProjectSheet.columnFollowingSelection(current: nil, session: sameMember,
                                                         fallbackAgentID: "w1", view: .open))

        // When no column is open, the project's coordinator brings it back (left for a plain session, then returned).
        XCTAssertEqual(
            SessionProjectSheet.columnFollowingSelection(current: nil, session: session("C1", project: "p1", role: .coordinator),
                                                         fallbackAgentID: "w1", view: .open),
            p1)
    }

    func testWidenedWindowFrameGrowsByTheShortfallSoTheColumnDocks() {
        let visible = CGRect(x: 0, y: 0, width: 1512, height: 900)
        // Detail 600 needs 480 + 320 + 1 = 801: grows 202 to the right, origin kept.
        let grown = SessionProjectSheet.widenedWindowFrame(
            window: CGRect(x: 100, y: 50, width: 1100, height: 720), visible: visible,
            maxWidth: .greatestFiniteMagnitude, detailWidth: 600, columnWidth: 320)
        XCTAssertEqual(grown, CGRect(x: 100, y: 50, width: 1302, height: 720))
        let measured = 600 + Double(grown!.width - 1100)
        XCTAssertFalse(SessionProjectSheet.desktopColumnVisibility(
            hasProject: true, handFolded: false, detailWidth: measured, columnWidth: 320, onDemand: false).crowds)

        // Against the screen's right edge: slides left to stay on screen.
        XCTAssertEqual(SessionProjectSheet.widenedWindowFrame(
            window: CGRect(x: 400, y: 50, width: 1100, height: 720), visible: visible,
            maxWidth: .greatestFiniteMagnitude, detailWidth: 600, columnWidth: 320),
            CGRect(x: 210, y: 50, width: 1302, height: 720))

        // Wider than the screen or the window's maximum: nil, the column floats instead.
        XCTAssertNil(SessionProjectSheet.widenedWindowFrame(
            window: CGRect(x: 0, y: 0, width: 1400, height: 720), visible: visible,
            maxWidth: .greatestFiniteMagnitude, detailWidth: 600, columnWidth: 320))
        XCTAssertNil(SessionProjectSheet.widenedWindowFrame(
            window: CGRect(x: 0, y: 0, width: 1100, height: 720), visible: visible,
            maxWidth: 1200, detailWidth: 600, columnWidth: 320))
    }

    func testDesktopColumnAutoFoldsWhenNarrowAndFloatsOnDemand() {
        // Wide window (detail 900 - column 320 - 1 = 579 >= 480): docks side-by-side.
        XCTAssertEqual(
            SessionProjectSheet.desktopColumnVisibility(
                hasProject: true, handFolded: false, detailWidth: 900, columnWidth: 320, onDemand: false),
            .init(open: true, crowds: false, overlay: false))

        // Wide window, hand-folded: stays closed.
        XCTAssertEqual(
            SessionProjectSheet.desktopColumnVisibility(
                hasProject: true, handFolded: true, detailWidth: 900, columnWidth: 320, onDemand: false),
            .init(open: false, crowds: false, overlay: false))

        // Narrow window (detail 600 - column 320 - 1 = 279 < 480): auto-folds (board 4).
        XCTAssertEqual(
            SessionProjectSheet.desktopColumnVisibility(
                hasProject: true, handFolded: false, detailWidth: 600, columnWidth: 320, onDemand: false),
            .init(open: false, crowds: true, overlay: false))

        // Narrow window, unfolded on demand via header button: floats as overlay over conversation.
        XCTAssertEqual(
            SessionProjectSheet.desktopColumnVisibility(
                hasProject: true, handFolded: false, detailWidth: 600, columnWidth: 320, onDemand: true),
            .init(open: true, crowds: true, overlay: true))

        // No project attached: never open.
        XCTAssertEqual(
            SessionProjectSheet.desktopColumnVisibility(
                hasProject: false, handFolded: false, detailWidth: 900, columnWidth: 320, onDemand: false),
            .init(open: false, crowds: false, overlay: false))
    }

    func testTheProjectColumnDragsToHalfTheWindowWhileTheConversationKeeps480() {
        XCTAssertEqual(SessionProjectSheet.columnDragRange(detailWidth: nil, windowWidth: nil), 240...480)
        XCTAssertEqual(SessionProjectSheet.columnDragRange(detailWidth: 800, windowWidth: 1100), 240...480)
        // A laptop-sized window: the conversation's 480 stops it before half the window.
        let range = SessionProjectSheet.columnDragRange(detailWidth: 1140, windowWidth: 1440)
        XCTAssertEqual(range, 240...659)
        XCTAssertFalse(SessionProjectSheet.desktopColumnVisibility(
            hasProject: true, handFolded: false, detailWidth: 1140,
            columnWidth: range.upperBound, onDemand: false).crowds)
        // A wide window: half the window stops it.
        XCTAssertEqual(SessionProjectSheet.columnDragRange(detailWidth: 2260, windowWidth: 2560), 240...1280)
    }
}
