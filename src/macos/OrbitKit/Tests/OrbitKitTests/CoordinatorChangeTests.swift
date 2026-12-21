import Foundation
import XCTest
@testable import OrbitKit

/// Where a project is coordinated from (docs/mocks/coordinator-move-workspace/04-change): Change
/// workspace's rows and its confirmation's words — held to the web's `lib/coordinatorWorkspace.ts`
/// and its tests — the Move panel's words for a coordinator, and the Apple shells that use them.
final class CoordinatorChangeTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String {
            "\(path) wasn't found above this test. If it moved, point this check at its new home — "
                + "don't delete the check."
        }
    }

    /// The file at `path` from the repository root, found by walking up from this test.
    private func source(_ path: String) throws -> String {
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

    private func decode(_ json: String) throws -> SessionMoveTargets {
        try JSONDecoder().decode(SessionMoveTargets.self, from: Data(json.utf8))
    }

    private func names(_ slug: String) -> String {
        slug == "codex" ? "Codex" : "Claude"
    }

    /// The coordinator of "Website Revamp" in orbit: one workspace the conversation can go to, one
    /// only a new one can open in (its runner away), one nothing can open in.
    private func coordinatorAnswer(reason: String? = nil, needsEnd: Bool = false) throws -> SessionMoveTargets {
        let whole = reason.map { "\"\($0)\"" } ?? "null"
        return try decode(#"""
        {"workspaceId":"w1","reason":\#(whole),"needsEnd":\#(needsEnd),"branch":null,"changedFiles":0,
         "coordinates":{"projectId":"p1","title":"Website Revamp"},
         "targets":[
          {"workspaceId":"w2","name":"orbit-prod","provider":"claude","runnerId":"r1","runnerName":"workstation-gpu",
           "runnerOnline":true,"reason":null,"conversation":"continues","folders":[],"startsCoordinator":true},
          {"workspaceId":"w3","name":"wikova-develop","provider":"codex","runnerId":"r2","runnerName":"wikova",
           "runnerOnline":false,"reason":"Codex keeps this conversation on workstation-gpu","conversation":"rebuilt",
           "folders":[],"startsCoordinator":true},
          {"workspaceId":"w4","name":"HPC","provider":"claude","reason":"This workspace has no runner.",
           "conversation":"rebuilt","folders":[],"startsCoordinator":false}
         ]}
        """#)
    }

    // MARK: the wire

    func testTheCoordinatorFieldsDecodeAndAnOlderAnswerLacksThem() throws {
        let answer = try coordinatorAnswer()
        XCTAssertEqual(answer.coordinates, SessionMoveCoordinates(projectId: "p1", title: "Website Revamp"))
        XCTAssertEqual(answer.targets.map(\.startsCoordinator), [true, true, false])

        let older = try decode(#"{"targets":[{"workspaceId":"w2","name":"site"}]}"#)
        XCTAssertNil(older.coordinates)
        XCTAssertEqual(older.targets.map(\.startsCoordinator), [false])
        XCTAssertNil(try decode(#"{"coordinates":null,"targets":[]}"#).coordinates)
    }

    // MARK: the rows for a conversation that exists

    /// Per workspace: the conversation comes along, a new one opens (with the server's why), or
    /// nothing can. The current one leads, with no detail — its Current mark says it.
    func testTheRowsFromTheTargets() throws {
        let rows = CoordinatorChangeLogic.rows(try coordinatorAnswer(), currentID: "w1", currentName: "orbit",
                                               providerName: names)
        XCTAssertEqual(rows.map(\.name), ["orbit", "orbit-prod", "wikova-develop", "HPC"])
        XCTAssertEqual(rows.map(\.detail), ["", "Claude · workstation-gpu", "Codex · wikova", "This workspace has no runner."])
        XCTAssertEqual(rows.map(\.way), [nil, .move, .new, nil])
        XCTAssertEqual(rows.map(\.reason), [nil, nil, "Codex keeps this conversation on workstation-gpu",
                                            "This workspace has no runner."])
        XCTAssertEqual(rows.map(\.isCurrent), [true, false, false, false])
        XCTAssertEqual(rows.map(\.runnerOffline), [false, false, true, false])
        // Mock 04 (iPhone): the second line says which way the project goes.
        XCTAssertEqual(rows.map(\.subtitle), ["", "Claude · workstation-gpu · Conversation comes along",
                                              "Codex · wikova · New conversation", "This workspace has no runner."])
    }

    func testOnlyNewStartsWhileTheSessionCannotMove() throws {
        let rows = CoordinatorChangeLogic.rows(try coordinatorAnswer(reason: "Stop the session first."),
                                               currentID: "w1", currentName: "orbit", providerName: names)
        XCTAssertEqual(rows[1].way, .new)
        XCTAssertEqual(rows[1].reason, "Stop the session first.")
    }

    // MARK: the rows when there is no conversation to bring

    private func agent(_ json: String) throws -> Agent {
        try JSONDecoder().decode(Agent.self, from: Data(json.utf8))
    }

    func testTheRowsFromTheWorkspaces() throws {
        let workspaces = [
            try agent(#"{"id":"w2","name":"orbit-prod","lastProvider":"claude","runnerId":"r1","enabled":true}"#),
            try agent(#"{"id":"w1","name":"orbit","runnerId":"r1","enabled":true}"#),
            try agent(#"{"id":"w3","name":"HPC","enabled":true}"#),
            try agent(#"{"id":"w4","name":"mac-tools","runnerId":"r1","enabled":false}"#),
            try agent(#"{"id":"w5","name":"wikova","lastProvider":"codex","runnerId":"r2"}"#),
            try agent(#"{"id":"w6","name":"new","runnerId":"r3"}"#),
        ]
        let runners = ["r1": "workstation-gpu"]
        let online = ["r1": true, "r2": false]
        let rows = CoordinatorChangeLogic.rows(workspaces, currentWorkspaceID: "w1",
                                               runnerName: { runners[$0] }, runnerOnline: { online[$0] },
                                               providerName: names)
        XCTAssertEqual(rows.map(\.name), ["orbit", "orbit-prod", "HPC", "mac-tools", "wikova", "new"],
                       "the current workspace leads")
        XCTAssertEqual(rows.map(\.way), [nil, .new, nil, nil, .new, .new])
        XCTAssertEqual(rows.map(\.detail), ["Claude · workstation-gpu", "Claude · workstation-gpu",
                                            "This workspace has no runner.", "This workspace is disabled.",
                                            "Codex", "Claude"])
        XCTAssertEqual(rows.map(\.isCurrent), [true, false, false, false, false, false])
        XCTAssertEqual(rows.map(\.runnerOffline), [false, false, false, false, true, false],
                       "a runner whose liveness isn't known yet is not said to be offline")
    }

    // MARK: the confirmations

    func testBothWaysWhereTheConversationComesAlong() {
        XCTAssertEqual(CoordinatorChangeCopy.title(project: "Website Revamp", to: "orbit-prod"),
                       "Coordinate Website Revamp from orbit-prod?")
        XCTAssertEqual(CoordinatorChangeCopy.moveParagraphs(
            to: "orbit-prod", from: "orbit",
            files: "3 changed files aren’t merged into main yet. They stay on branch b in orbit."), [
            "Move conversation: this conversation goes to orbit-prod and continues there. 3 changed files aren’t merged into main yet. They stay on branch b in orbit.",
            "Start a new one there: this conversation is completed and stays readable in orbit, and a new, empty one opens in orbit-prod.",
            "Either way, its tasks keep running where they are.",
        ])
        XCTAssertEqual(CoordinatorChangeCopy.moveParagraphs(to: "b", from: "a", files: nil).first,
                       "Move conversation: this conversation goes to b and continues there.")
    }

    func testWhyFirstWhenOnlyANewOneCanOpenThere() {
        XCTAssertEqual(CoordinatorChangeCopy.newParagraphs(to: "wikova", from: "orbit", outgoing: .open,
                                                           reason: "Codex keeps this conversation on workstation-gpu"), [
            "This conversation can’t come along: Codex keeps this conversation on workstation-gpu.",
            "It is completed — a turn in flight finishes first — and stays readable in orbit. A new, empty one opens in wikova.",
            "Its tasks keep running where they are.",
        ])
        XCTAssertEqual(CoordinatorChangeCopy.newAction("wikova", outgoing: .open), "Complete and start in wikova")
    }

    func testNothingToCompleteOrExplainWhenTheConversationIsOverOrGone() {
        XCTAssertEqual(CoordinatorChangeCopy.newParagraphs(to: "b", from: "a", outgoing: .completed, reason: nil).first,
                       "It stays completed and readable in a. A new, empty one opens in b.")
        XCTAssertEqual(CoordinatorChangeCopy.newParagraphs(to: "b", from: nil, outgoing: .none, reason: "x"), [
            "A new, empty one opens in b.",
            "Its tasks keep running where they are.",
        ])
        XCTAssertEqual(CoordinatorChangeCopy.newAction("b", outgoing: .none), "Start in b")
        XCTAssertEqual(CoordinatorChangeCopy.newAction("b", outgoing: .completed), "Start in b")
    }

    func testTheSheetsWords() {
        XCTAssertEqual(CoordinatorChangeCopy.sub("Website Revamp", from: "orbit"), "Website Revamp · coordinated from orbit")
        XCTAssertEqual(CoordinatorChangeCopy.sub("Website Revamp", from: nil), "Website Revamp")
    }

    /// The files sentence Change's Move conversation carries is the Move panel's own.
    func testTheFilesSentence() {
        XCTAssertNil(SessionMoveCopy.filesSentence(SessionMoveTargets(), from: "orbit"))
        XCTAssertEqual(SessionMoveCopy.filesSentence(SessionMoveTargets(branch: "b", changedFiles: 2), from: "orbit"),
                       "Changes made so far stay on branch b in orbit.")
        XCTAssertEqual(SessionMoveCopy.filesSentence(SessionMoveTargets(branch: "b", changedFiles: 3, unmergedFiles: 1),
                                                     from: "orbit"),
                       "1 changed file isn’t merged into main yet. It stays on branch b in orbit.")
        XCTAssertEqual(SessionMoveCopy.filesSentence(SessionMoveTargets(branch: "b", changedFiles: 3, unmergedFiles: 3,
                                                                        mergeTarget: "dev"), from: "orbit"),
                       "3 changed files aren’t merged into dev yet. They stay on branch b in orbit.")
    }

    func testWhatIsLeftBehindIsReadOffTheCard() {
        func status(_ state: ProjectCoordinationState, _ lifecycle: SessionLifecycleState?) -> ProjectCoordinatorStatus {
            ProjectCoordinatorStatus(projectId: "p1", state: state, coordination: .init(
                session: lifecycle.map { .init(id: "s1", lifecycleState: $0) }))
        }
        XCTAssertEqual(OutgoingCoordinator(status(.live, .open)), .open)
        XCTAssertEqual(OutgoingCoordinator(status(.live, .completed)), .completed)
        XCTAssertEqual(OutgoingCoordinator(status(.trashed, .trash)), .none)
        XCTAssertEqual(OutgoingCoordinator(status(.neverOpened, nil)), .none)
        XCTAssertEqual(OutgoingCoordinator(nil), .none)
        XCTAssertEqual(CoordinatorChangeLogic.conversationID(status(.live, .completed)), "s1")
        XCTAssertNil(CoordinatorChangeLogic.conversationID(status(.trashed, .trash)), "a conversation in Trash stays")
        XCTAssertNil(CoordinatorChangeLogic.conversationID(status(.neverOpened, nil)))
    }

    // MARK: the Move panel

    func testTheTitleLineAndTheGroupFooterNameTheProject() throws {
        let answer = try coordinatorAnswer()
        XCTAssertEqual(SessionMoveCopy.sessionLine("Coordinate the revamp", answer),
                       "Coordinate the revamp · Coordinator of Website Revamp")
        XCTAssertEqual(SessionMoveCopy.sessionLine("Fix it", SessionMoveTargets()), "Fix it")
        XCTAssertEqual(SessionMoveCopy.sessionLine("Fix it", nil), "Fix it")

        XCTAssertEqual(SessionWorkspaceMoveLogic.groupFooter(answer), "The project’s coordinator moves with it.")
        let stuck = SessionMoveTargets(reason: "It is running.", coordinates: answer.coordinates)
        XCTAssertEqual(SessionWorkspaceMoveLogic.groupFooter(stuck), "It is running.", "why it can't leave wins")
        XCTAssertNil(SessionWorkspaceMoveLogic.groupFooter(SessionMoveTargets()))
    }

    /// The Move panel's own confirmation for a coordinator, word for word as the web's `moveConfirmParagraphs`.
    func testTheMovePanelsCoordinatorConfirmation() throws {
        let answer = try coordinatorAnswer(needsEnd: true)
        let prod = answer.targets[0]
        XCTAssertEqual(SessionMoveCopy.confirmTitle(prod, answer), "Move the coordinator to orbit-prod?")
        XCTAssertEqual(SessionMoveCopy.confirmTitle(prod), "Move to orbit-prod?")
        XCTAssertEqual(SessionMoveCopy.confirmMessage(answer, to: prod, from: "orbit"),
                       "The conversation moves with it. Your next message continues it in orbit-prod.\n\n"
                       + "Website Revamp is coordinated from orbit-prod from now on, and its row moves to "
                       + "orbit-prod’s list. Its tasks keep running where they are.\n\n"
                       + "Until you message it again, Orbit’s updates for the project wait on the project page.")
        XCTAssertFalse(SessionMoveCopy.confirmMessage(try coordinatorAnswer(), to: prod, from: "orbit")
            .contains("Orbit’s updates"), "an already released coordinator has nothing to add")
    }

    // MARK: the web's words

    /// Every sentence above is the web's, by the same catalog keys: the web's `changeCopy` and its
    /// confirmations name `'projects.<key>'`, this end `OrbitL10n.Projects.<key>`.
    func testTheWordsAreTheWebs() throws {
        let lib = try source("src/web/src/lib/coordinatorWorkspace.ts")
        let swift = try source("src/macos/OrbitKit/Sources/OrbitKit/App/CoordinatorChange.swift")
        for (member, key) in [("button", "projectChangeButton"), ("title", "projectChangeTitle"),
                              ("current", "projectChangeCurrent"), ("runnerOffline", "projectRunnerOffline"),
                              ("comesAlong", "projectChangeComesAlong"), ("newConversation", "projectChangeNewConversation"),
                              ("foot", "projectChangeFoot"), ("disabled", "projectWorkspaceDisabled"),
                              ("noRunner", "projectWorkspaceNoRunner"), ("move", "projectChangeMove"),
                              ("startThere", "projectChangeStartThere")] {
            XCTAssertTrue(lib.contains("\(member): t('projects.\(key)'),"), "changeCopy.\(member) is no longer projects.\(key)")
            XCTAssertTrue(swift.contains("public var \(member): String { l10n.t(OrbitL10n.Projects.\(key)) }"),
                          "CoordinatorChangeCopy.Words.\(member) is no longer projects.\(key)")
        }
        XCTAssertTrue(lib.contains("cancel: t('common.cancel'),"))
        XCTAssertTrue(swift.contains("public var cancel: String { l10n.t(OrbitL10n.Common.cancel) }"))
        for key in ["projectChangeSub", "projectChangeConfirmTitle", "projectChangeMoveLine", "projectChangeStartLine",
                    "projectChangeEitherWay", "projectChangeCannotCome", "projectChangeCompletesIn", "projectChangeCompletes",
                    "projectChangeStaysIn", "projectChangeStays", "projectChangeOpensEmpty", "projectChangeTasksKeep",
                    "projectChangeCompleteAndStart", "projectChangeStartIn"] {
            XCTAssertTrue(lib.contains("t('projects.\(key)'"), "coordinatorWorkspace.ts no longer says projects.\(key)")
            XCTAssertTrue(swift.contains("OrbitL10n.Projects.\(key)"), "CoordinatorChange.swift no longer says projects.\(key)")
        }
        // The same joins: a files sentence after the move line, a reason ended as a sentence.
        XCTAssertTrue(lib.contains("files ? `${move} ${files}` : move,"))
        XCTAssertTrue(lib.contains("const sentence = (text: string): string => (/[.!?]$/.test(text) ? text : `${text}.`);"))
    }

    /// Change in Simplified Chinese: the same keys, the same arguments, words that are not English.
    func testChangeRendersInSimplifiedChinese() {
        let zh = OrbitL10n(.zhHans)
        let words = CoordinatorChangeCopy.Words(zh)
        XCTAssertEqual(words.title(project: "Website Revamp", to: "orbit-prod"),
                       zh.t(OrbitL10n.Projects.projectChangeConfirmTitle, ["project": "Website Revamp", "to": "orbit-prod"]))
        XCTAssertEqual(words.sub("Website Revamp", from: "orbit"),
                       zh.t(OrbitL10n.Projects.projectChangeSub, ["project": "Website Revamp", "from": "orbit"]))
        XCTAssertEqual(words.newParagraphs(to: "b", from: "a", outgoing: .open, reason: "x"), [
            zh.t(OrbitL10n.Projects.projectChangeCannotCome, ["reason": "x."]),
            zh.t(OrbitL10n.Projects.projectChangeCompletesIn, ["from": "a", "to": "b"]),
            zh.t(OrbitL10n.Projects.projectChangeTasksKeep),
        ])
        XCTAssertEqual(words.newAction("b", outgoing: .open), zh.t(OrbitL10n.Projects.projectChangeCompleteAndStart, ["to": "b"]))
        let row = CoordinatorChangeRow(workspaceId: "w", name: "w", provider: "claude", detail: "Claude", way: .move,
                                       reason: nil, isCurrent: false, runnerOffline: false)
        XCTAssertEqual(row.subtitle, "Claude · Conversation comes along")
        XCTAssertEqual(row.subtitle(zh), "Claude · \(zh.t(OrbitL10n.Projects.projectChangeComesAlong))")
        for (chinese, english) in [(words.button, CoordinatorChangeCopy.button), (words.title, CoordinatorChangeCopy.title),
                                   (words.current, CoordinatorChangeCopy.current),
                                   (words.runnerOffline, CoordinatorChangeCopy.runnerOffline),
                                   (words.comesAlong, CoordinatorChangeCopy.comesAlong),
                                   (words.newConversation, CoordinatorChangeCopy.newConversation),
                                   (words.foot, CoordinatorChangeCopy.foot), (words.disabled, CoordinatorChangeCopy.disabled),
                                   (words.noRunner, CoordinatorChangeCopy.noRunner), (words.cancel, CoordinatorChangeCopy.cancel),
                                   (words.move, CoordinatorChangeCopy.move), (words.startThere, CoordinatorChangeCopy.startThere),
                                   (CoordinatorDraftCopy.keep(zh), CoordinatorDraftCopy.keep),
                                   (CoordinatorDraftCopy.detail(zh), CoordinatorDraftCopy.detail),
                                   (CoordinatorDraftCopy.failed("x", l10n: zh), CoordinatorDraftCopy.failed("x"))] {
            XCTAssertNotEqual(chinese, english)
        }
        XCTAssertEqual(CoordinatorDraftCopy.failed("x"), "Couldn't start the new coordinator — x.")
        XCTAssertEqual(CoordinatorDraftCopy.detail,
                       "— the current one is completed when you send. Pick what it runs on above, and say what it should pick up first")
        XCTAssertEqual(CoordinatorDraftCopy.keep, "Keep the current coordinator")
    }

    func testTheWebsFolderAndCardWords() throws {
        let folders = try source("src/web/src/lib/sessionFolders.ts")
        for literal in ["coordinatorOf: (project: string) => t('sessions.folderCoordinatorOf', { project })",
                        "coordinatorMoves: t('sessions.folderCoordinatorMoves')",
                        "t('sessions.folderFilesStay', { branch: answer.branch, workspace: fromWorkspace })",
                        "t('sessions.folderFilesUnmerged', {",
                        "target: answer.mergeTarget ?? 'main',"] {
            XCTAssertTrue(folders.contains(literal), "sessionFolders.ts no longer says \(literal)")
        }
        let card = try source("src/web/src/components/ProjectCoordinatorCard.tsx")
        XCTAssertTrue(card.contains(": t('projects.projectSplitReplaceOpen'),"))
        XCTAssertEqual(ProjectPage.startNewCoordinatorDetail(finished: false),
                       OrbitL10n(.en).t(OrbitL10n.Projects.projectSplitReplaceOpen))
    }

    // MARK: the Apple shells

    private func app(_ relative: String) throws -> String {
        try source("src/macos/OrbitApp/Sources/OrbitApp/\(relative)")
    }

    /// The coordinator row's menu has exactly Change workspace… and Start a new coordinator, each with
    /// what it does, on both platforms; the Unavailable and Trash cards open the same Change.
    func testTheProjectPageOffersChangeWorkspace() throws {
        let view = try app("Views/ProjectsView.swift")
        let macMenuStart = try XCTUnwrap(view.range(of: "OrbitMenu(align: .trailing, minWidth: 300, wrapLabels: true) {\n                    OrbitMenuAction(CoordinatorChangeCopy.Words(l10n).button, subtitle: CoordinatorChangeCopy.Words(l10n).foot,"),
                                         "the macOS coordinator menu leads with Change workspace…")
        let macMenuEnd = try XCTUnwrap(view.range(of: "} label: { isOpen in", range: macMenuStart.upperBound..<view.endIndex))
        let macMenu = String(view[macMenuStart.lowerBound..<macMenuEnd.lowerBound])
        XCTAssertTrue(macMenu.contains("ProjectPage.startNewCoordinator"))
        XCTAssertEqual(macMenu.components(separatedBy: "OrbitMenuAction(").count - 1, 2, "two macOS items, no more")

        let popoverStart = try XCTUnwrap(view.range(of: "private func iosCoordinatorMenuPopover("),
                                         "iOS uses a wide popover for coordinator options")
        let popoverEnd = try XCTUnwrap(view.range(of: "private func showsRunFacts(",
                                                  range: popoverStart.upperBound..<view.endIndex))
        let popover = String(view[popoverStart.lowerBound..<popoverEnd.lowerBound])
        XCTAssertTrue(popover.contains("Text(CoordinatorChangeCopy.Words(l10n).button)"))
        XCTAssertTrue(popover.contains("Text(CoordinatorChangeCopy.Words(l10n).foot)"), "as the web's menu says under it")
        XCTAssertTrue(popover.contains("Text(ProjectPage.Words(l10n).startNewCoordinator)"))
        XCTAssertTrue(popover.contains("Text(ProjectPage.startNewCoordinatorDetail(finished: finished, l10n: l10n))"))
        XCTAssertEqual(popover.components(separatedBy: "Button {").count - 1, 2, "two iOS items, no more")
        XCTAssertTrue(view.contains("iosCoordinatorMenuPopover(store, finished: finished)\n                        .presentationCompactAdaptation(.popover)"))
        XCTAssertFalse(view.contains("primaryAction:"),
                       "the iOS coordinator options menu must open on a normal tap, never hide behind a long-press")
        for part in ["Button { pageSheet = .coordinatorChange } label: {\n                        HStack(spacing: 8) {\n                            Text(l10n.t(OrbitL10n.Common.workspace))",
                     "if status.state == .neverOpened { iosNeverOpened(store, status) }",
                     "Text(l10n.t(OrbitL10n.Projects.projectCoordinatorOpensIn))",
                     "Text(l10n.t(OrbitL10n.Projects.projectChooseWorkspace))",
                     "currentWorkspaceID: store.coordinator?.coordination.workspaceId\n                                               ?? store.coordinator?.openability.landing?.workspaceId,",
                     "currentWorkspaceName: store.coordinator?.coordination.workspaceName\n                                               ?? store.coordinator?.openability.landing?.workspaceName)",
                     "if status.state == .unavailable || status.state == .trashed {\n                    Button(CoordinatorChangeCopy.Words(l10n).button) { pageSheet = .coordinatorChange }",
                     "CoordinatorChangeSheet(projectTitle: document.title,",
                     "sessionID: CoordinatorChangeLogic.conversationID(store.coordinator),",
                     ".orbitConfirmation({ CoordinatorChangeCopy.Words(l10n).title(project: document.title, to: $0.row.name) },",
                     "Button(CoordinatorChangeCopy.Words(l10n).move) { moveCoordinatorConversation(store, to: pick.row, targets: targets) }",
                     ".keyboardShortcut(.defaultAction)",
                     "Button(CoordinatorChangeCopy.Words(l10n).startThere) { replaceCoordinator(store, inWorkspace: pick.row.workspaceId) }",
                     "Button(CoordinatorChangeCopy.Words(l10n).newAction(pick.row.name, outgoing: outgoing),",
                     "role: outgoing == .open ? .destructive : nil) {",
                     "Button(CoordinatorChangeCopy.Words(l10n).cancel, role: .cancel) {}",
                     "await model.moveSession(sessionID, to: target, folder: nil)",
                     "files: SessionMoveCopy.filesSentence(targets, from: from ?? \"\", l10n: l10n))"] {
            XCTAssertTrue(view.contains(part), "ProjectsView lacks `\(part)`")
        }
        let en = OrbitL10n(.en), zh = OrbitL10n(.zhHans)
        XCTAssertEqual(en.t(OrbitL10n.Common.workspace), "Workspace")
        XCTAssertEqual(en.t(OrbitL10n.Projects.projectCoordinatorOpensIn), "Opens in")
        XCTAssertEqual(en.t(OrbitL10n.Projects.projectChooseWorkspace), "Choose a workspace…")
        XCTAssertEqual(zh.t(OrbitL10n.Common.workspace), "工作区")
        XCTAssertEqual(zh.t(OrbitL10n.Projects.projectCoordinatorOpensIn), "打开位置")
        XCTAssertEqual(zh.t(OrbitL10n.Projects.projectChooseWorkspace), "选择工作区…")
        let changeEn = CoordinatorChangeCopy.Words(en), changeZh = CoordinatorChangeCopy.Words(zh)
        XCTAssertEqual(changeEn.button, "Change workspace…")
        XCTAssertEqual(changeZh.button, "更改工作区…")
        XCTAssertEqual(changeEn.move, "Move conversation")
        XCTAssertEqual(changeZh.move, "移动会话")
        XCTAssertEqual(changeEn.startThere, "Start a new one there")
        XCTAssertEqual(changeZh.startThere, "在那里新建会话")
        XCTAssertEqual(changeEn.cancel, "Cancel")
        XCTAssertEqual(changeZh.cancel, "取消")
        XCTAssertEqual(changeEn.newAction("ws05", outgoing: .open), "Complete and start in ws05")
        XCTAssertEqual(changeZh.newAction("ws05", outgoing: .open), "完成并在 ws05 中启动")
        XCTAssertEqual(changeEn.newAction("ws05", outgoing: .none), "Start in ws05")
        XCTAssertEqual(changeZh.newAction("ws05", outgoing: .none), "在 ws05 中启动")
        XCTAssertEqual(changeEn.title(project: "Aurora", to: "ws05"), "Coordinate Aurora from ws05?")
        XCTAssertEqual(changeZh.title(project: "Aurora", to: "ws05"), "改在 ws05 中协调 Aurora？")
        // The English statics the rest of the app still reads are the same words.
        XCTAssertEqual(CoordinatorChangeCopy.button, changeEn.button)
        XCTAssertEqual(CoordinatorChangeCopy.move, changeEn.move)
        for gone in ["StartCoordinatorCopy", "SessionMoveSheet(", "movingCoordinator"] {
            XCTAssertFalse(view.contains(gone), "ProjectsView still has `\(gone)`")
        }
        let sheet = try app("Views/CoordinatorChangeSheet.swift")
        for part in ["targets = try await app.sessionMoveTargets(sessionID)",
                     "CoordinatorChangeLogic.rows(\n                agents?.orderedItems ?? [],",
                     "CoordinatorChangeLogic.rows(\n            targets, currentID: currentWorkspaceID,",
                     ".disabled(row.way == nil)", "Text(row.subtitle(l10n))",
                     "@Environment(\\.l10n) private var l10n",
                     "private var words: CoordinatorChangeCopy.Words { CoordinatorChangeCopy.Words(l10n) }",
                     "CoordinatorChangeLogic.listRows(rows, failure: targetsFailure, l10n: l10n)",
                     "Text(words.current)", "Text(words.runnerOffline)",
                     "Text(words.sub(projectTitle, from: currentWorkspaceName))",
                     "Text(words.foot)", ".navigationTitle(words.title)", "Button(words.cancel) { dismiss() }"] {
            XCTAssertTrue(sheet.contains(part), "CoordinatorChangeSheet lacks `\(part)`")
        }
        XCTAssertTrue(try app("ProjectsModel.swift").contains(
            "try await api.replaceProjectCoordinator(projectID, workspaceID: workspaceID)"))
    }

    /// The Move panel keeps the coordinator's line and footer, and offers no Start new here….
    func testTheMovePanelNoLongerStartsACoordinator() throws {
        let sheet = try app("Views/SessionMoveSheet.swift")
        XCTAssertTrue(sheet.contains("SessionMoveCopy.sessionLine(SessionHeader.title(for: session, fallbackAgent: workspace.name),"))
        XCTAssertTrue(sheet.contains("SessionWorkspaceMoveLogic.groupFooter(targets, l10n: l10n)"))
        for gone in ["startsNew", "StartCoordinatorCopy", "startCoordinator(", "startingIn"] {
            XCTAssertFalse(sheet.contains(gone), "SessionMoveSheet still has `\(gone)`")
        }
        XCTAssertTrue(try app("Views/SessionMoveTargetPage.swift").contains("SessionMoveCopy.confirmTitle(current, answer, l10n: l10n)"))
        XCTAssertFalse(try app("AppModel.swift").contains("func startCoordinator(ofProject"))
    }
}
