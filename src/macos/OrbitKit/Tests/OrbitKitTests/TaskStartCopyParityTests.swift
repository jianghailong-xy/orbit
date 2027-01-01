import Foundation
import XCTest
@testable import OrbitKit

/// The two clients read one `taskStart` payload the same way and say the same words about it, and
/// this is the tripwire that keeps them doing it.
///
/// `TaskStart.swift` is a hand-copy of the browser's reading of the payload and of the card's words
/// (`lib/taskStartCard.ts`), and of the few words the card component writes inline
/// (`TaskStartCard.tsx`). The Swift client and the browser bundle share no compiler, so a sentence
/// reworded at one end would simply never appear at the other. The judgment chips themselves are
/// `TaskJudgmentCopy`'s, which `TaskJudgmentCopyParityTests` already holds to the task panel — and the
/// web suite holds its card's copy of them to the same panel.
///
/// Shaped after `OpenItemDeliveryCopyParityTests`, including the part that matters most: a missing
/// counterpart is a FAILURE and never an `XCTSkip`.
final class TaskStartCopyParityTests: XCTestCase {

    private static let webLib = "src/web/src/lib/taskStartCard.ts"
    private static let webCard = "src/web/src/components/TaskStartCard.tsx"
    private static let shared = "src/shared/src/task-start.ts"

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case missing(String)
        case notDeclared(what: String, file: String)

        var description: String {
            switch self {
            case .noRepo:
                return "\(TaskStartCopyParityTests.webLib) was not found above this test file. "
                    + "OrbitKit's task-start card is one half of a pair; if the web half moved, move "
                    + "this check with it rather than deleting it."
            case .missing(let path):
                return "\(path) was not found. Either it moved — then point this check at its new "
                    + "home — or it is gone, and this client is now mirroring something that no "
                    + "longer exists."
            case .notDeclared(let what, let file):
                return "\(what) was not found in \(file). Either it was renamed — then rename it here "
                    + "too, which is what this check is for — or it is gone."
            }
        }
    }

    /// The repo root, found by walking up from this file until the web's reader is under foot.
    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.webLib).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        // Deliberately a failure and not an `XCTSkip`, for the reason in the type's note above.
        throw ParityError.noRepo
    }

    /// A web source with its string literals put back together — where TypeScript wraps a sentence
    /// is a formatting decision, the words are the contract.
    private func flat(_ relative: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relative)
        guard FileManager.default.fileExists(atPath: url.path) else {
            throw ParityError.missing(relative)
        }
        return try String(contentsOf: url, encoding: .utf8)
            .replacingOccurrences(of: "['\"`]\\s*\\+\\s*['\"`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*(['\"`])", with: "= $1", options: .regularExpression)
    }

    private func captures(_ source: String, _ pattern: String) throws -> [String] {
        let re = try NSRegularExpression(pattern: pattern)
        return re.matches(in: source, range: NSRange(source.startIndex..., in: source)).compactMap {
            guard $0.numberOfRanges > 1, let range = Range($0.range(at: 1), in: source) else { return nil }
            return String(source[range])
        }
    }

    private func section(_ source: String, from: String, to: String, _ file: String) throws -> String {
        guard let start = source.range(of: from),
              let end = source.range(of: to, range: start.upperBound..<source.endIndex) else {
            throw ParityError.notDeclared(what: "\(from) … \(to)", file: file)
        }
        return String(source[start.lowerBound..<end.lowerBound])
    }

    // MARK: the payload

    func testEveryFieldOfTheCardIsCalledWhatSharedCallsIt() throws {
        let shared = try flat(Self.shared)
        let body = try section(shared, from: "export interface TaskStartCard {", to: "\n}", Self.shared)
        let theirs = try captures(body, "(?m)^  (\\w+)\\??:")
        let mine = Mirror(reflecting: TaskStart(taskId: "t", title: "x")).children.compactMap(\.label)

        XCTAssertFalse(theirs.isEmpty, "no field of the interface was captured — the check is asleep")
        XCTAssertEqual(mine, theirs, "TaskStartCard's fields drifted — first is this client's (in "
                           + "declaration order), second is the interface in \(Self.shared).")
    }

    func testTheCriteriaAreSpelledTheSameOnBothEnds() throws {
        let shared = try flat(Self.shared)
        let declared = try captures(shared, "export type TaskStartCriterion = (.+?);").first
        let theirs = try XCTUnwrap(declared, "TaskStartCriterion is not declared in \(Self.shared)")
            .split(separator: "|")
            .map { $0.trimmingCharacters(in: .whitespaces).trimmingCharacters(in: CharacterSet(charactersIn: "'")) }
        XCTAssertEqual(TaskStartCriterion.allCases.map(\.rawValue), theirs)
    }

    func testTheReaderRequiresTheSameTwoKeys() throws {
        let web = try flat(Self.webLib)
        XCTAssertTrue(web.contains("typeof card.taskId !== 'string' || card.taskId === ''"))
        XCTAssertTrue(web.contains("typeof card.title !== 'string' || card.title === ''"))
        XCTAssertTrue(web.contains("auto: card.auto === true"), "auto defaults to false at both ends")
        XCTAssertNil(TaskStart.parse(.object(["taskStart": .object(["title": .string("x")])])))
        XCTAssertNil(TaskStart.parse(.object(["taskStart": .object(["taskId": .string("t")])])))
    }

    // MARK: the words

    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/Transcript/TaskStart.swift"

    /// Both ends draw the card from the same catalog keys: the web's reader and card name each one,
    /// and so does this client's `TaskStartCard`.
    func testTheCardsWordsAreTheWebsCatalogKeys() throws {
        let web = try flat(Self.webLib) + flat(Self.webCard)
        let swift = try flat(Self.swiftCopy)
        for key in ["taskStartLabel", "taskStartAuto", "taskStartShowDetails", "taskStartHideDetails",
                    "taskStartCriteria", "taskStartProjectInstructions", "taskStartInstructions", "taskStartShowCommand", "taskStartOpenTask",
                    "taskStartRaw", "taskStartUndelivered", "taskStartProject", "taskStartTaskId",
                    "taskStartHowCommand", "taskStartHowOwner", "taskStartHowEvidence", "taskStartHowVerification"] {
            XCTAssertTrue(web.contains("'projects.\(key)'"), "the web's task-start card is missing projects.\(key)")
            XCTAssertTrue(swift.contains("OrbitL10n.Projects.\(key)"), "TaskStart.swift is missing OrbitL10n.Projects.\(key)")
        }
        XCTAssertTrue(web.contains("t('common.showLess')"), "the web's command fold no longer says common.showLess")
        XCTAssertTrue(swift.contains("OrbitL10n.Common.showLess"))
        for (criterion, key) in [("EXECUTABLE", "approvalBatchJudgedCommand"), ("VERIFICATION", "approvalBatchJudgedCheck"),
                                 ("EVIDENCE_JUDGMENT", "approvalBatchJudgedEvidence"),
                                 ("OWNER_CONFIRMED", "approvalBatchJudgedOwner")] {
            XCTAssertTrue(web.contains("\(criterion): 'sessions.\(key)'"), "TASK_START_JUDGED_BY.\(criterion) drifted")
            XCTAssertTrue(swift.contains("OrbitL10n.Sessions.\(key)"), "TaskStart.swift is missing sessions.\(key)")
        }
        XCTAssertTrue(web.contains("const DESCRIPTION_FOLD_CHARS = \(TaskStartCard.descriptionFoldChars);"),
                      "the fold drifted: \(Self.webLib) folds a description at a different length")
    }

    /// English still reads exactly as it did, through the catalog's English.
    func testTheCardsEnglishWords() {
        XCTAssertEqual([TaskStartCard.header, TaskStartCard.autoLabel, TaskStartCard.projectLabel,
                        TaskStartCard.showDetails, TaskStartCard.hideDetails, TaskStartCard.criteriaHeading,
                        TaskStartCard.projectInstructionsHeading, TaskStartCard.instructionsHeading, TaskStartCard.showCommand, TaskStartCard.hideCommand,
                        TaskStartCard.openTask, TaskStartCard.rawSummary, TaskStartCard.undelivered],
                       ["Task started", "Auto-started", "Project", "Show details", "Hide details",
                        "Acceptance criteria", "Project instructions", "List instructions", "Show full command", "Show less",
                        "Open the task ↗", "What the agent was told", "The session has not confirmed it received this."])
        func how(_ c: TaskStartCriterion) -> String? {
            TaskStartCard.judgedHow(TaskStart(taskId: "t", title: "x", completionCriterion: c, acceptanceExpectedExitCode: 23))
        }
        XCTAssertEqual(how(.executable), "Runs after each turn: exit 23 → Done, else Failed.")
        XCTAssertEqual(how(.ownerConfirmed), "You confirm it in Orbit once the run says it is done — or send it back.")
        XCTAssertEqual(how(.evidenceJudgment), "The run submits evidence; an independent session confirms it.")
        XCTAssertEqual(how(.verification), "A separate verification task judges the work; this run does not settle it.")
        XCTAssertEqual(TaskStartCard.judgedBy(TaskStart(taskId: "t", title: "x", completionCriterion: .ownerConfirmed)),
                       "Judged by · the account owner")
    }

    /// Simplified Chinese comes from the same keys.
    func testTheCardsWordsRenderInSimplifiedChinese() {
        let l10n = OrbitL10n(.zhHans)
        let zh = TaskStartCard.Words(l10n)
        XCTAssertEqual(zh.header, l10n.t(OrbitL10n.Projects.taskStartLabel))
        XCTAssertEqual(zh.hideCommand, l10n.t(OrbitL10n.Common.showLess))
        for (chinese, english) in [(zh.header, TaskStartCard.header), (zh.autoLabel, TaskStartCard.autoLabel),
                                   (zh.showDetails, TaskStartCard.showDetails), (zh.hideDetails, TaskStartCard.hideDetails),
                                   (zh.criteriaHeading, TaskStartCard.criteriaHeading),
                                   (zh.projectInstructionsHeading, TaskStartCard.projectInstructionsHeading),
                                   (zh.instructionsHeading, TaskStartCard.instructionsHeading),
                                   (zh.showCommand, TaskStartCard.showCommand), (zh.hideCommand, TaskStartCard.hideCommand),
                                   (zh.openTask, TaskStartCard.openTask), (zh.rawSummary, TaskStartCard.rawSummary),
                                   (zh.undelivered, TaskStartCard.undelivered),
                                   (zh.projectRow("x").before, TaskStartCard.projectLabel)] {
            XCTAssertNotEqual(chinese, english)
        }
        let card = TaskStart(taskId: "01a0cca7-8609-70ed-a0e2-d4b55b832b60", title: "x",
                             completionCriterion: .executable, acceptanceExpectedExitCode: 3)
        XCTAssertEqual(TaskStartCard.judgedHow(card, l10n: l10n),
                       l10n.t(OrbitL10n.Projects.taskStartHowCommand, ["code": "3"]))
        XCTAssertEqual(TaskStartCard.judgedBy(card, l10n: l10n), l10n.t(OrbitL10n.Sessions.approvalBatchJudgedCommand))
        XCTAssertEqual(TaskStartCard.meta(card, l10n: l10n),
                       l10n.t(OrbitL10n.Projects.taskStartTaskId, ["id": .text(PublicID.toPublic(card.taskId))]))
    }

    /// The few words the web card writes around a value rather than as a bare key.
    func testTheCardComponentWritesTheSameInlineWords() throws {
        let card = try flat(Self.webCard)
        XCTAssertTrue(card.contains("segments('projects.taskStartProject', { title: card.project.title })"),
                      "the project row is no longer the title tagged inside projects.taskStartProject")
        XCTAssertTrue(card.contains("t('projects.taskStartTaskId', { id: taskPublic ?? card.taskId })"),
                      "the footnote's task id drifted")
        XCTAssertTrue(TaskStartCard.meta(TaskStart(taskId: "01a0cca7-8609-70ed-a0e2-d4b55b832b60", title: "x"))
            .hasPrefix("Task "))
    }
}
