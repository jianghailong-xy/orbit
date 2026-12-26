import Foundation
import XCTest
@testable import OrbitKit

/// The two clients say the same words about the same refusal, and this is the tripwire that keeps
/// them saying them.
///
/// `TaskRunHandoff.swift` draws its visible strings from the same catalog keys
/// `src/web/src/lib/taskRunHandoff.ts` and `TaskRunHandoffNotice.tsx` read (`projects.taskRun…`).
/// Nothing in a build catches a key changed at one end only — the Swift client and the browser
/// bundle share no compiler — so this reads the other end's source and compares the keys, then
/// renders the English and the Simplified Chinese.
///
/// Shaped after `CriteriaDecisionCopyParityTests`, including the part that matters most: a missing
/// counterpart is a FAILURE and never an `XCTSkip`. A check that quietly opts out reports green on
/// exactly the day the thing it watches goes missing.
///
/// Two deliberate non-assertions, both plumbing rather than copy:
///  - the web builds `/sessions/<id>` hrefs and this client routes with `.session(id)`, so there is
///    no URL here to compare;
///  - the resend interval is milliseconds over there and a `TimeInterval` here. The INTERVAL is
///    asserted; its unit is each end's own.
final class TaskRunHandoffCopyParityTests: XCTestCase {

    private static let webFile = "src/web/src/lib/taskRunHandoff.ts"

    /// The repo root, found by walking up from this file until the web module is under foot.
    /// Not a fixed number of `..` hops: the depth of this file is not the thing being asserted.
    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(
                atPath: dir.appendingPathComponent(Self.webFile).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        // Deliberately a failure and not an `XCTSkip`, for the reason in the type's note above.
        throw ParityError.noRepo
    }

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case noLiteral(String)
        var description: String {
            switch self {
            case .noRepo:
                return "\(TaskRunHandoffCopyParityTests.webFile) was not found above this test "
                    + "file. OrbitKit's task-run refusals are one half of a pair; if the web half "
                    + "moved, move this check with it rather than deleting it."
            case .noLiteral(let anchor):
                return "no string literal in \(TaskRunHandoffCopyParityTests.webFile) contains "
                    + "\(anchor.debugDescription). The web end either re-worded that sentence or "
                    + "stopped writing it as one literal — either way the two clients are no "
                    + "longer known to agree."
            }
        }
    }

    /// The web module's source with its string literals put back together and its prose removed.
    ///
    /// TypeScript wraps a long sentence as `'…' + '…'` — or as backtick templates joined the same
    /// way — across lines, and where that wrap falls is a formatting decision while the words are
    /// the contract. So adjacent literals are joined whichever quotes they use, and a value sitting
    /// on the line under its `=` or `:` is pulled up, which lets every assertion below name the
    /// declaration it is about rather than guess at the wrapping.
    ///
    /// Comments go first, and that is not tidiness: this file's own doc comments quote identifiers
    /// in backticks, and a scan for backtick literals that ran over them would match prose.
    private func flatWeb() throws -> String {
        let source = try String(contentsOf: try repoRoot().appendingPathComponent(Self.webFile),
                                encoding: .utf8)
        return source
            .replacingOccurrences(of: "/\\*[\\s\\S]*?\\*/", with: "", options: .regularExpression)
            .replacingOccurrences(of: "//[^\n]*", with: "", options: .regularExpression)
            .replacingOccurrences(of: "[=:]\\s*\\n\\s*(?=['`\"])", with: "= ",
                                  options: .regularExpression)
            .replacingOccurrences(of: "['`\"]\\s*\\+\\s*['`\"]", with: "",
                                  options: .regularExpression)
    }

    private func conflict(_ fields: String) throws -> TaskRunHandoff.Conflict {
        try XCTUnwrap(TaskRunHandoff.readConflict(APIError.http(status: 409, body: "{\(fields)}")))
    }

    // MARK: the catalog keys

    private static let notice = "src/web/src/components/TaskRunHandoffNotice.tsx"
    private static let swiftFile = "src/macos/OrbitKit/Sources/OrbitKit/App/TaskRunHandoff.swift"

    private func read(_ relative: String) throws -> String {
        try String(contentsOf: try repoRoot().appendingPathComponent(relative), encoding: .utf8)
    }

    func testBothEndsReadTheSameCatalogKeys() throws {
        let web = try flatWeb() + read(Self.notice)
        let swift = try read(Self.swiftFile)
        for key in ["taskRunHandedOverTitle", "taskRunHandedOverBody", "taskRunHeldTitle", "taskRunHeldBody",
                    "taskRunEndingTitle", "taskRunEndingBody", "taskRunPinTitle", "taskRunPinBody",
                    "taskRunSwitchTitle", "taskRunSwitchBody", "taskRunOpenRun", "taskRunClearPin",
                    "taskRunStopAndContinue", "taskRunKeepRunning", "taskRunRun", "taskRunOpenHint",
                    "taskRunAnotherProvider", "taskRunDifferentOne", "taskRunPickedOne",
                    "taskRunSwitchNoteLive", "taskRunSwitchNoteNext", "taskRunWorkingSession",
                    "taskRunStartFailed"] {
            XCTAssertTrue(web.contains("'projects.\(key)'"), "the web's task-run handoff is missing projects.\(key)")
            XCTAssertTrue(swift.contains("OrbitL10n.Projects.\(key)"), "TaskRunHandoff.swift is missing OrbitL10n.Projects.\(key)")
        }
        XCTAssertTrue(web.contains("t('common.retry')"), "the web's Retry entry no longer says common.retry")
        XCTAssertTrue(swift.contains("OrbitL10n.Common.retry"))
    }

    /// English reads exactly as it did.
    func testTheEnglishWordsAreUnchanged() {
        XCTAssertEqual(TaskRunHandoff.handedOverTitle, "Sent to the run working on this task")
        XCTAssertEqual(TaskRunHandoff.handedOverBody, "This session was replaced by a newer run, so your message went there.")
        XCTAssertEqual(TaskRunHandoff.heldTitle, "A newer run has this task")
        XCTAssertEqual(TaskRunHandoff.heldBody, "Another run is working on this task, so this one cannot take it. "
                           + "Open the run that has it and carry on there.")
        XCTAssertEqual(TaskRunHandoff.endingTitle, "That run is stopping")
        XCTAssertEqual(TaskRunHandoff.endingBody, "The run working on this task is on its way out. Nothing is lost — "
                           + "this goes through as soon as it lets go.")
        XCTAssertEqual(TaskRunHandoff.pinTitle, "This task is pinned to a different provider")
        XCTAssertEqual(TaskRunHandoff.switchTitle, "Stop the run that is going?")
        XCTAssertEqual([TaskRunHandoff.openTheRun, TaskRunHandoff.clearThePin, TaskRunHandoff.stopAndContinue,
                        TaskRunHandoff.keepItRunning, TaskRunHandoff.runEntryLabel, TaskRunHandoff.retryEntryLabel,
                        TaskRunHandoff.openRunEntryHint],
                       ["Open the run", "Clear the task's pin", "Stop it and continue", "Keep it running", "Run",
                        "Retry", "A run of this task is going — open it"])
    }

    /// Simplified Chinese from the same keys, the built sentences included.
    func testTheWordsRenderInSimplifiedChinese() throws {
        let l10n = OrbitL10n(.zhHans)
        let zh = TaskRunHandoff.Words(l10n)
        for (chinese, english) in [(zh.handedOverTitle, TaskRunHandoff.handedOverTitle),
                                   (zh.handedOverBody, TaskRunHandoff.handedOverBody),
                                   (zh.heldTitle, TaskRunHandoff.heldTitle), (zh.heldBody, TaskRunHandoff.heldBody),
                                   (zh.endingTitle, TaskRunHandoff.endingTitle), (zh.endingBody, TaskRunHandoff.endingBody),
                                   (zh.pinTitle, TaskRunHandoff.pinTitle), (zh.switchTitle, TaskRunHandoff.switchTitle),
                                   (zh.openTheRun, TaskRunHandoff.openTheRun), (zh.clearThePin, TaskRunHandoff.clearThePin),
                                   (zh.stopAndContinue, TaskRunHandoff.stopAndContinue),
                                   (zh.keepItRunning, TaskRunHandoff.keepItRunning),
                                   (zh.runEntryLabel, TaskRunHandoff.runEntryLabel),
                                   (zh.retryEntryLabel, TaskRunHandoff.retryEntryLabel),
                                   (zh.openRunEntryHint, TaskRunHandoff.openRunEntryHint)] {
            XCTAssertNotEqual(chinese, english)
        }
        let pin = try XCTUnwrap(TaskRunHandoff.readConflict(APIError.http(status: 409, body: """
        {"code":"TASK_RUN_PIN_CONFLICT","pinnedTo":"deepseek","taskId":"t","conflictingSessionId":"s"}
        """), l10n: l10n))
        XCTAssertEqual(pin.title, l10n.t(OrbitL10n.Projects.taskRunPinTitle))
        XCTAssertEqual(pin.body, l10n.t(OrbitL10n.Projects.taskRunPinBody,
                                        ["pinned": "deepseek", "running": .text(l10n.t(OrbitL10n.Projects.taskRunDifferentOne))]))
        XCTAssertEqual(pin.actions.map(\.label), [zh.openTheRun, zh.clearThePin])
        XCTAssertEqual(TaskRunHandoff.stillHeldAfterWaiting(pin, l10n: l10n).body, zh.heldBody)
        XCTAssertEqual(TaskRunHandoff.providerSwitchNote(from: "claude", to: "deepseek", liveRun: true, l10n: l10n),
                       l10n.t(OrbitL10n.Projects.taskRunSwitchNoteLive, ["from": "claude", "to": "deepseek"]))
    }

    /// How long to wait, and how many times waiting is a plan. A client that waited longer than the
    /// other would resend into a refusal it had already been told about; one that gave up sooner
    /// would call a run "still there" while the other was still clearing it.
    func testBothEndsWaitTheSameAmountAndGiveUpAtTheSamePoint() throws {
        let web = try flatWeb()
        XCTAssertTrue(web.contains("TASK_RUN_RESEND_AFTER_MS = 2000"),
                      "the interval drifted — this end waits "
                          + "\(Int(TaskRunHandoff.resendAfter * 1000))ms")
        XCTAssertEqual(TaskRunHandoff.resendAfter, 2)
        XCTAssertTrue(
            web.contains("TASK_RUN_RESEND_MAX_ATTEMPTS = \(TaskRunHandoff.resendMaxAttempts)"),
            "the number of resends drifted")
    }

    // MARK: the sentences that are built rather than declared

    /// The pin refusal's body, built at both ends out of the two provider names by one key.
    func testThePinSentenceIsBuiltFromTheSameWords() throws {
        XCTAssertTrue(try flatWeb().contains("t('projects.taskRunPinBody', { pinned, running })"))
        let built = try conflict("""
        "code":"TASK_RUN_PIN_CONFLICT","pinnedTo":"deepseek","runningOn":"claude",
        "taskId":"t","conflictingSessionId":"s"
        """)
        XCTAssertEqual(built.body, "This task is pinned to deepseek, and the run working on it is on claude. A run "
                           + "keeps its provider for its whole life, so deepseek starts with the next one.")
    }

    /// The confirmation's body — the one sentence in this whole file that authorises something
    /// destructive, so the promise it makes about the stopped run's branch has to be the same
    /// promise at both ends.
    func testTheStopAndContinueQuestionIsAskedInTheSameWords() throws {
        XCTAssertTrue(try flatWeb().contains("t('projects.taskRunSwitchBody', { running, requested })"))
        let built = try conflict("""
        "code":"TASK_RUN_PROVIDER_SWITCH_CONFIRMATION_REQUIRED",
        "runningProvider":"claude","requestedProvider":"deepseek",
        "confirm":{"field":"stopSessionId","value":"s"},
        "taskId":"t","conflictingSessionId":"s"
        """)
        XCTAssertEqual(built.body, "This task is being worked on claude. A run keeps its provider for its whole life, "
                           + "so continuing on deepseek means stopping that one first — its branch and worktree are kept.")
    }

    /// The composer's note about when a provider pick takes hold, in both of its forms.
    func testTheComposerSaysTheSameThingAboutWhenAPickTakesHold() throws {
        let web = try flatWeb()
        XCTAssertTrue(web.contains("t('projects.taskRunSwitchNoteLive', { from, to })"))
        XCTAssertTrue(web.contains("t('projects.taskRunSwitchNoteNext', { to })"))
        XCTAssertEqual(TaskRunHandoff.providerSwitchNote(from: "claude", to: "deepseek", liveRun: true),
                       "The turn in flight finishes on claude. Your next one uses deepseek.")
        XCTAssertEqual(TaskRunHandoff.providerSwitchNote(from: "claude", to: "deepseek", liveRun: false),
                       "Your next message uses deepseek.")
    }

    /// The codes themselves, which are the contract under all of the above: a client that branched
    /// on a code the other end does not send would show a card nobody else shows.
    func testBothEndsBranchOnTheSameCodes() throws {
        let web = try flatWeb()
        for code in ["TASK_ALREADY_RUNNING", "TASK_RUN_PIN_CONFLICT",
                     "TASK_RUN_PROVIDER_SWITCH_CONFIRMATION_REQUIRED"] {
            XCTAssertTrue(web.contains("case '\(code)'"),
                          "\(Self.webFile) no longer branches on \(code)")
        }
        // The field that separates the two situations one code covers, and the field that says the
        // message was delivered elsewhere. Both are read by name at both ends.
        XCTAssertTrue(web.contains("conflictingSessionEnding"))
        XCTAssertTrue(web.contains("routedToSessionId"))
    }
}
