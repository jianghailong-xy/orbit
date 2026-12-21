import Foundation
import XCTest
@testable import OrbitKit

/// The two clients say the same words on "Start this project?", by the same catalog keys, and this
/// is the tripwire that keeps them saying them.
///
/// The browser draws every sentence of the start card, of How it runs and of the settings line from
/// the shared catalog (`projects.start…`) in `lib/projectStart.ts` and `StartProjectCard.tsx`, and
/// this client draws the same sentences from the same keys (`StartProject`, `RunSettings`). Nothing
/// in a build catches a key changed at one end only, so this reads the other end's source, and both
/// ends' renders are held in English and in Simplified Chinese.
///
/// Shaped after `AcceptanceConfirmationCopyParityTests`, including the part that matters most: a
/// missing counterpart is a FAILURE and never an `XCTSkip`. What is NOT compared, deliberately: the
/// `ago` words, which each end takes from its own clock.
final class StartProjectCardCopyParityTests: XCTestCase {

    private static let words = "src/web/src/lib/projectStart.ts"
    private static let card = "src/web/src/components/StartProjectCard.tsx"
    private static let workspace = "src/web/src/components/WorkspaceView.tsx"
    private static let console = "src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift"
    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/App/StartProject.swift"

    /// Sentinels that occur in no sentence: a count with no digit the copy uses, and a title and a
    /// seal made of letters the copy never puts together.
    private static let count = 23
    private static let title = "Aurora"
    private static let seal = "qqqqzzzzqqqq"

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case missing(String)
        var description: String {
            switch self {
            case .noRepo:
                return "\(StartProjectCardCopyParityTests.words) was not found above this test file. "
                    + "The native start card is one half of a pair; if the web half moved, move this "
                    + "check with it rather than deleting it."
            case .missing(let relative):
                return "\(relative) was not found. If it moved, move this check with it rather than "
                    + "deleting it."
            }
        }
    }

    /// The repo root, found by walking up from this file until the web module is under foot.
    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.words).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        // Deliberately a failure and not an `XCTSkip`, for the reason in the type's note above.
        throw ParityError.noRepo
    }

    /// One web source with its string literals put back together: TypeScript wraps a long sentence
    /// as `'…' + '…'` (or a template followed by a quoted string) across lines, and where that wrap
    /// falls is formatting while the words are the contract. A value sitting on the line under its
    /// `=` is pulled up.
    private func flat(_ relative: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relative)
        guard FileManager.default.fileExists(atPath: url.path) else {
            throw ParityError.missing(relative)
        }
        return try String(contentsOf: url, encoding: .utf8)
            .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*'", with: "= '", options: .regularExpression)
    }

    /// The web draws `projects.<key>` and this end `OrbitL10n.Projects.<key>`, for every key.
    private func assertKeys(_ web: String, _ keys: [String], file: StaticString = #filePath, line: UInt = #line) throws {
        let swift = try flat(Self.swiftCopy)
        for key in keys {
            XCTAssertTrue(web.contains("'projects.\(key)'"), "the web no longer draws projects.\(key)",
                          file: file, line: line)
            XCTAssertTrue(swift.contains("OrbitL10n.Projects.\(key)"),
                          "StartProject.swift no longer draws OrbitL10n.Projects.\(key)", file: file, line: line)
        }
    }

    private let zh = OrbitL10n(.zhHans)
    private var n: String { "\(Self.count)" }

    // MARK: the card

    func testTheCardsFixedWordsAreTheWebsKeys() throws {
        let web = try flat(Self.words) + flat(Self.card)
        try assertKeys(web, ["startProjectTitle", "startReadyToStart", "startHowItRuns", "startNoLine",
                             "startViewTasks", "startTaskGraph", "startProjectAction", "startChatPlaceholder",
                             "startNobodyAsked", "startNoCoordinatorYet", "startNotRecorded", "startRequestGone",
                             "startOpensCoordinator", "startPreviewSummary", "startDoneWhenHead", "startPlanHead",
                             "startPlanHeadLevels", "startAskedLine", "startExplanation", "startBarOpensCoordinator",
                             "startBarStartsNow", "startBarConfirms", "startBarSeal", "startEachMergeInto",
                             "startTasksYouConfirm", "startProblemsUnresolved", "startWithinMinutes",
                             "startWithinHours", "startYouConfirm", "startCriteriaChanges",
                             "startSettingsSuggestedNote", "startChangeLater", "startInParallel"])
        // The few words the card draws without a constant on the web side are still the web card's.
        let card = try flat(Self.card) + flat("src/web/src/components/StartPlanGraph.tsx")
        for key in ["startOpenWholeGraph", "startCoordinator", "startMore",
                    "startLess", "startNow", "startYou", "startViewDetailsAndAct", "startViewDetails",
                    "startComesToYou"] {
            XCTAssertTrue(card.contains("'projects.\(key)'") || web.contains("'projects.\(key)'"),
                          "the web start card no longer draws projects.\(key)")
            XCTAssertTrue(try flat(Self.swiftCopy).contains("OrbitL10n.Projects.\(key)"),
                          "StartProject.swift no longer draws OrbitL10n.Projects.\(key)")
        }
    }

    func testTheCardsFixedWordsRenderInEnglishAndSimplifiedChinese() {
        XCTAssertEqual([StartProject.title, StartProject.readyToStart, StartProject.doneWhen, StartProject.plan,
                        StartProject.howItRuns, StartProject.landsWhenCommits, StartProject.viewTasks,
                        StartProject.taskGraph, StartProject.action, StartProject.chatPlaceholder,
                        StartProject.nobodyAsked, StartProject.noCoordinatorYet, StartProject.coordinator,
                        StartProject.more, StartProject.less, StartProject.notRecorded, StartProject.now,
                        StartProject.you, StartProject.viewDetailsAndAct, StartProject.viewDetails,
                        StartProject.openWholeGraph, StartProject.provenance, StartProject.comesToYou,
                        StartProject.youConfirm, StartProject.criteriaChanges, StartProject.changeLater],
                       ["Start this project?", "Ready to start", "Done when", "Plan", "How it runs",
                        "Lands on the project’s branch when a task commits", "View tasks ›", "Task graph",
                        "Start the project", "What should change before it starts?", "Nobody asked yet",
                        "no coordinator yet", "Coordinator", "More", "Less", "That start was not recorded",
                        "Now", "You", "View details & act", "View details", "Open the whole graph ⤢",
                        "FROM ORBIT", "Comes to you", "you confirm it", "Any change to the criteria",
                        "You can change any of these later on the project page."])
        XCTAssertEqual(StartProject.requestGone,
                       "The plan changed after the coordinator asked, so this request no longer stands. Orbit "
                           + "shows the card again when the coordinator asks to start the new plan.")
        XCTAssertEqual(StartProject.opensCoordinator,
                       "This project has no coordinator yet. Orbit opens one where its tasks run when it starts.")
        XCTAssertEqual(StartProject.previewSummary(Self.title, criteria: Self.count, tasks: 24),
                       "Aurora · 23 criteria · 24 tasks")
        let words = StartProject.Words(zh)
        XCTAssertEqual(words.title, zh.t(OrbitL10n.Projects.startProjectTitle))
        for (chinese, english) in [(words.title, StartProject.title), (words.readyToStart, StartProject.readyToStart),
                                   (words.howItRuns, StartProject.howItRuns), (words.action, StartProject.action),
                                   (words.requestGone, StartProject.requestGone),
                                   (words.opensCoordinator, StartProject.opensCoordinator),
                                   (words.viewDetailsAndAct, StartProject.viewDetailsAndAct),
                                   (words.zoomOutForWholePlan, StartProject.zoomOutForWholePlan),
                                   (words.openGraphLabel, StartProject.openGraphLabel)] {
            XCTAssertNotEqual(chinese, english)
        }
        XCTAssertEqual(StartProject.previewSummary(Self.title, criteria: Self.count, tasks: 24, l10n: zh),
                       zh.t(OrbitL10n.Projects.startPreviewSummary,
                            ["title": .text(Self.title), "criteria": .number(Self.count), "tasks": .number(24)]))
    }

    /// A request with no line (rulings D1, D8): one sentence in place of the line, main branch,
    /// delivery and landing check rows, sentences that name no branch, and a press that sends no line.
    func testARequestWithNoLineIsDrawnAndSentAsTheWebDoes() throws {
        let web = try flat(Self.words)
        XCTAssertTrue(web.contains("if (line === null) return t('projects.startRunAutomaticOnNoLine');"),
                      "the web no longer words a request with no line on its own")
        XCTAssertTrue(web.contains("input.line === 'MAIN' && input.deliveryMode !== 'AGENT_PUSH'"),
                      "the web no longer lists a merge for a main line only")
        XCTAssertEqual(RunSettings.automaticSaysNoLine, "The coordinator decides when each task is done.")
        let card = try flat(Self.card)
        for literal in [
            "line: settings.line ?? null,",
            "...(draft.line ? { line: draft.line } : {}),",
            "...(draft.line === 'PROJECT_BRANCH' ? {",
            "{draft.line === null ? (",
            "<div className=\"start-card-hint\">{t('projects.startNoLine')}</div>",
            "{draft.line === 'MAIN' && draft.deliveryMode !== null ? (",
        ] {
            XCTAssertTrue(card.contains(literal), "\(Self.card) no longer says \(literal)")
        }
        XCTAssertFalse(card.contains("data-landing-check="), "\(Self.card) must not draw dead v1 Landing check row")
        XCTAssertFalse(card.contains("RUN_MERGE_CHECK"), "\(Self.card) must not draw dead v1 Merge check row")
    }

    func testTheSectionHeadsAndTheHeaderLineRenderInBothLanguages() throws {
        XCTAssertEqual(StartProject.doneWhenHead(Self.count), "Done when · 23 criteria")
        XCTAssertEqual(StartProject.doneWhenHead(1), "Done when · 1 criterion")
        XCTAssertEqual(StartProject.planHead(Self.count), "Plan · 23 tasks")
        XCTAssertEqual(StartProject.planHead(1), "Plan · 1 task")
        XCTAssertEqual(StartProject.planHead(Self.count, levels: 4), "Plan · 23 tasks in 4 levels")
        XCTAssertEqual(StartProject.askedLine("AGO"), "The coordinator asked AGO")
        XCTAssertEqual(StartProject.askedLine(nil), StartProject.coordinatorAsked)
        XCTAssertEqual(StartProject.nobodyAskedLine(hasCoordinator: false), "Nobody asked yet · no coordinator yet")
        XCTAssertEqual(StartProject.nobodyAskedLine(hasCoordinator: true), StartProject.nobodyAsked)
        XCTAssertEqual(StartProject.doneWhenHead(Self.count, l10n: zh),
                       zh.t(OrbitL10n.Projects.startDoneWhenHead, ["count": .number(Self.count)]))
        XCTAssertEqual(StartProject.planHead(Self.count, levels: 4, l10n: zh),
                       zh.t(OrbitL10n.Projects.startPlanHeadLevels, ["count": .number(Self.count), "levels": .number(4)]))
        XCTAssertEqual(StartProject.askedLine("AGO", l10n: zh), zh.t(OrbitL10n.Projects.startAskedLine, ["ago": "AGO"]))
        XCTAssertNotEqual(StartProject.nobodyAskedLine(hasCoordinator: false, l10n: zh),
                          StartProject.nobodyAskedLine(hasCoordinator: false))
    }

    func testTheParagraphsAndTheLineUnderStartRenderInBothLanguages() throws {
        let web = try flat(Self.words)
        XCTAssertEqual(StartProject.explanation(Self.count),
                       "Orbit derives done from these 23 criteria and nothing else. If they change later, it "
                           + "asks you to confirm the new version — the project keeps running.")
        XCTAssertTrue(web.contains(
            "return t(asked ? 'projects.startSettingsSuggestedNote' : 'projects.startChangeLater');"))
        XCTAssertEqual(StartProject.howItRunsNote(asked: true),
                       "\(StartProject.settingsSuggested) \(StartProject.changeThemLater)")
        XCTAssertEqual(StartProject.howItRunsNote(asked: false), StartProject.changeLater)
        XCTAssertEqual(StartProject.barCaption(opensCoordinator: false, startsNow: ["X", "Y"],
                                               criteria: Self.count, seal: Self.seal),
                       "Starts X and Y now · confirms these \(n) criteria · seal \(Self.seal)")
        XCTAssertEqual(StartProject.barCaption(opensCoordinator: true, startsNow: [], criteria: 1,
                                               seal: Self.seal),
                       "Opens a coordinator · confirms this criterion")
        XCTAssertEqual(StartProject.howItRunsNote(asked: true, l10n: zh), zh.t(OrbitL10n.Projects.startSettingsSuggestedNote))
        XCTAssertEqual(StartProject.explanation(Self.count, l10n: zh),
                       zh.t(OrbitL10n.Projects.startExplanation, ["count": .number(Self.count)]))
        XCTAssertEqual(StartProject.barCaption(opensCoordinator: true, startsNow: [], criteria: 1, seal: Self.seal, l10n: zh),
                       "\(zh.t(OrbitL10n.Projects.startBarOpensCoordinator)) · "
                           + zh.t(OrbitL10n.Projects.startBarConfirms, ["count": .number(1)]))
    }

    /// What still comes to the owner, in the words both ends build each line from.
    func testWhatComesToTheOwnerIsSaidInTheWebsWords() throws {
        let web = try flat(Self.words)
        XCTAssertEqual(StartProject.tasksYouConfirm(Self.count), "23 tasks you confirm")
        XCTAssertEqual(StartProject.problemsUnresolved(within: "WITHIN"), "Problems it can’t resolve within WITHIN")
        XCTAssertTrue(web.contains("`${task.label} · ${task.title}`"),
                      "the web no longer names a task the owner confirms the way this end does")
        XCTAssertTrue(web.contains("Math.max(1, Math.round(seconds / 60))"))
        XCTAssertTrue(web.contains("Math.round(seconds / 3600)"))
        XCTAssertEqual(StartProject.within(seconds: 7_200), "2 h")
        XCTAssertEqual(StartProject.within(seconds: 600), "10 min")
        XCTAssertEqual(StartProject.eachMergeIntoMain, "Each merge into main")
        XCTAssertEqual(StartProject.within(seconds: 7_200, l10n: zh),
                       zh.t(OrbitL10n.Projects.startWithinHours, ["count": .number(2)]))
        let items = StartProject.comesToYou(line: .main, ownerConfirmed: [], escalationSeconds: 7_200, l10n: zh)
        XCTAssertEqual(items.map(\.text), [
            zh.t(OrbitL10n.Projects.startEachMergeInto, ["main": "main"]),
            zh.t(OrbitL10n.Projects.startCriteriaChanges),
            zh.t(OrbitL10n.Projects.startProblemsUnresolved,
                 ["within": .text(zh.t(OrbitL10n.Projects.startWithinHours, ["count": .number(2)]))]),
        ])
    }

    /// The plan's own words: a level of several tasks, the names a list is joined with, and the rule
    /// that reads a task's label off its title.
    func testThePlansWordsMatchTheWebWhole() throws {
        let web = try flat(Self.words)
        XCTAssertEqual(StartProject.inParallel(Self.count), "23 in parallel")
        XCTAssertTrue(web.contains("t('sessions.ownerRequestListSeparator')") && web.contains("t('sessions.ownerRequestListLast')"),
                      "the web no longer lists names with the catalog's list words")
        XCTAssertEqual(StartProject.joinAnd(["A", "B", "C"]), "A, B and C")
        XCTAssertNotEqual(StartProject.joinAnd(["A", "B", "C"], l10n: zh), "A, B and C")
        XCTAssertTrue(web.contains("/^([A-Z]\\d{1,2}[a-z]?)(?:[.):：]|\\s)/u"),
                      "the web no longer reads P1a as a label the way this end does")
        XCTAssertEqual(StartProject.planTaskLabel("P1a · wiki-worker"), "P1a")
        XCTAssertEqual(StartProject.inParallel(Self.count, l10n: zh),
                       zh.t(OrbitL10n.Projects.startInParallel, ["count": .number(Self.count)]))
    }

    // MARK: How it runs

    func testHowItRunsDrawsTheWebsKeys() throws {
        // The card draws "Tasks land on" itself (its row head and the select's label), not `projectStart.ts`.
        let web = try flat(Self.words) + flat(Self.card)
        try assertKeys(web, ["startRunTasksLandOn", "startRunLineProjectBranch", "startRunLineProjectBranchHint",
                             "startRunLineMain", "startRunLineMainHint", "startRunCoordinator", "startRunNotCode",
                             "startRunAutomaticHintProjectBranch", "startRunAutomaticHintMain",
                             "startRunAutomaticHintMainNoDelivery", "startRunAutomaticOnChecked",
                             "startRunAutomaticOnUnchecked", "startRunAutomaticOnMain", "startRunAutomaticOnNoLine",
                             "startRunAutomaticOnAgentPush", "startRunAutomaticHintAgentPush", "startRunTasksAtATime",
                             "startRunCountAtATime", "startRunMainBranch", "startRunMainBranchHint",
                             "startRunLastChoiceFor", "startRunMainBranchRemembers", "startRunLastChosen",
                             "startRunBranchesIn", "startRunTypeABranch", "startRunUseBranch",
                             "startRunDeliveryPlatformHint", "startRunDeliveryAgentPushHint",
                             "startRunAgentPushConfirmTitle", "startRunAgentPushConfirmBody",
                             "startRunAgentPushConfirm", "startRunDeliveryNeedsMainLine",
                             "startRunLineMainHintAgentPush"])
        let card = try flat(Self.card) + web
        for key in ["startRunDelivery", "startRunDeliveryPlatform", "startRunDeliveryAgentPush", "startRunAtMost"] {
            XCTAssertTrue(card.contains("'projects.\(key)'"), "the web no longer draws projects.\(key)")
            XCTAssertTrue(try flat(Self.swiftCopy).contains("OrbitL10n.Projects.\(key)"))
        }
        XCTAssertEqual(RunSettings.tasksAtATime(1), "task at a time")
        XCTAssertEqual(RunSettings.tasksAtATime(Self.count), "tasks at a time")
        XCTAssertEqual(RunSettings.lineMain, "Directly into main")
        XCTAssertEqual(RunSettings.lineMain("master"), "Directly into master")
        XCTAssertEqual(RunSettings.automaticHintMain,
                       "The coordinator runs it for you: it decides when each task is done and handles conflicts "
                           + "and failed checks. Merging into main always asks you — to skip that card, choose “The agent "
                           + "pushes it” under Delivery. The criteria and anything irreversible stay yours.")
        XCTAssertEqual(RunSettings.automaticOnMain,
                       "The coordinator decides when each task is done. Each merge into main still asks you.")
        // The Automatic sentence follows the line, and the merge half is the half that changes.
        XCTAssertTrue(web.contains("t(line === 'MAIN' ? 'projects.startRunAutomaticHintMain' : 'projects.startRunAutomaticHintProjectBranch', { main })"),
                      "the web no longer picks the Automatic sentence by the line")
        XCTAssertEqual(RunSettings.automaticHint(.main, main: "trunk", l10n: zh),
                       zh.t(OrbitL10n.Projects.startRunAutomaticHintMain, ["main": "trunk"]))
        XCTAssertNotEqual(RunSettings.Words(zh).tasksLandOn, RunSettings.tasksLandOn)
        XCTAssertNotEqual(RunSettings.deliveryHint(line: .main, mode: .agentPush, l10n: zh),
                          RunSettings.deliveryHint(line: .main, mode: .agentPush))
        // The most tasks the number accepts is the door's bound at both ends.
        XCTAssertTrue(try flat(Self.card).contains(
            "export const START_MAX_CONCURRENT_TASKS = \(StartProject.maxConcurrentTasks);"),
                      "the web card no longer bounds the count where this end does")
    }

    /// The one line a start's settings are said in afterwards, on its receipt and on the Project
    /// started card — every part of it in the web's words.
    func testTheSettingsLineIsBuiltFromTheWebsWords() throws {
        let web = try flat(Self.words)
        try assertKeys(web, ["startRunSummaryMergeCheckSet", "startRunSummaryNoMergeCheck", "startRunSettingDiffers"])
        XCTAssertFalse(web.contains("key: 'automatic'"),
                       "the web says Automatic in the settings line again, which this end no longer does")
        XCTAssertTrue(web.contains("text: t('projects.startRunCountAtATime', { count: tasks })"),
                      "the web no longer says the count the way this end does")
        XCTAssertTrue(web.contains("`project/${project[1]!.slice(0, 5)}…`"),
                      "the web no longer shortens a project branch the way this end does")
        let settings = ProjectStartSettings(line: .projectBranch,
                                            projectBranchName: "refs/heads/project/34WvwUS8YMXfOfWbMqVuu",
                                            automatic: false, maxConcurrentTasks: Self.count,
                                            mergeCheckCommand: nil)
        XCTAssertEqual(RunSettings.parts(settings).map(\.text),
                       ["project/34Wvw…", "\(n) tasks at a time", "no merge check"])
        XCTAssertEqual(RunSettings.parts(settings).map(\.key), ProjectStartSettingKey.allCases.filter { $0 != .automatic },
                       "the parts are in card order, the order `PROJECT_START_SETTING_KEYS` lists, less `automatic`")
        XCTAssertEqual(RunSettings.parts(settings, l10n: zh).map(\.text),
                       ["project/34Wvw…", zh.t(OrbitL10n.Projects.startRunCountAtATime, ["count": .number(Self.count)]),
                        zh.t(OrbitL10n.Projects.startRunSummaryNoMergeCheck)])
    }

    // MARK: the card's actions, and where else its words are said

    func testTheSecondActionAndTheSessionRowSayTheSharedWords() throws {
        // The second action, at both ends, is the word three other controls already use.
        XCTAssertTrue(try flat(Self.card).contains("{t('sessions.ownerRequestChat')}"),
                      "the web start card no longer takes its second action's word from the "
                          + "shared key (`Approvals.chatAction` at this end)")
        XCTAssertEqual(OwnerConfirmations.sendBackAction, Approvals.chatAction)
        // The session row over a project waiting to be started says what the card asks.
        XCTAssertTrue(try flat(Self.workspace).contains(
            "if (s.waitingKind === 'START_REQUEST') return t('projects.startReadyToStart');"),
                      "the web session row no longer says Ready to start for a start request")
        XCTAssertEqual(SessionWaitingKind(rawValue: "START_REQUEST"), .startRequest)
    }

    /// What a press the door did not take says: written into the console, over its own reason.
    func testTheRefusalTheConsoleSaysIsTheWebsSentence() throws {
        let url = try repoRoot().appendingPathComponent(Self.console)
        let console = try String(contentsOf: url, encoding: .utf8)
        XCTAssertTrue(console.contains("\"\\(StartProject.notRecorded) — "),
                      "the native console no longer says StartProject.notRecorded over a refused "
                          + "start")
    }
}
