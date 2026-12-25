import Foundation
import XCTest
@testable import OrbitKit

/// How a task's detail says a row is judged: the chip under its title, the header button on a row
/// with no work of its own, and the card naming the check that settles it. All of it is a hand-copy
/// of the browser's `components/TaskDetailPanel.tsx` (`GATE_ACTION_LABEL`, `GATE_CHIP`,
/// `COMPLETION_CRITERION_CHIP`, `VERIFICATION_SUBJECT_HINT`, `VERIFIER_CARD_HEADING`,
/// `VERIFIER_CARD_ENTRY` and the card's `Open` / `PASS` / `FAIL`). The two clients share no
/// compiler, so a sentence reworded at one end simply never appears at the other — and this is the
/// one surface where both tell a reader what settles the row in front of them. The Reopen question
/// is stated on that same panel, so its words are pinned here too.
///
/// Shaped after `WatchStripCopyParityTests`, including the part that matters most: a missing
/// counterpart is a FAILURE and never an `XCTSkip`. A check that quietly opts out reports green on
/// exactly the day the thing it watches goes missing.
final class TaskJudgmentCopyParityTests: XCTestCase {

    private static let webPanel = "src/web/src/components/TaskDetailPanel.tsx"

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case missing(String)
        case notDeclared(what: String, file: String)

        var description: String {
            switch self {
            case .noRepo:
                return "\(TaskJudgmentCopyParityTests.webPanel) was not found above this test file. "
                    + "OrbitKit's task detail is one half of a pair; if the web half moved, move this "
                    + "check with it rather than deleting it."
            case .missing(let path):
                return "\(path) was not found. Either it moved — then point this check at its new "
                    + "home — or it is gone, and this client is now mirroring something that no "
                    + "longer exists."
            case .notDeclared(let what, let file):
                return "\(what) was not found in \(file). Either it was renamed — then rename it "
                    + "here too, which is what this check is for — or it is gone."
            }
        }
    }

    /// The repo root, found by walking up from this file until the web panel is under foot. Not a
    /// fixed number of `..` hops: how deep this test file sits is not the thing being asserted.
    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.webPanel).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        // Deliberately a failure and not an `XCTSkip`, for the reason in the type's note above.
        throw ParityError.noRepo
    }

    /// The web panel with its string literals put back together: TypeScript wraps a long sentence
    /// as `'…' + '…'` across lines and lets a value sit on the line under its `=`; where those wraps
    /// fall is a formatting decision while the words are the contract.
    private func flat() throws -> String {
        let url = try repoRoot().appendingPathComponent(Self.webPanel)
        guard FileManager.default.fileExists(atPath: url.path) else {
            throw ParityError.missing(Self.webPanel)
        }
        return try String(contentsOf: url, encoding: .utf8)
            .replacingOccurrences(of: "['\"`]\\s*\\+\\s*['\"`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*(['\"])", with: "= $1", options: .regularExpression)
    }

    /// The one capture of `pattern`, or a failure naming what went missing rather than a green run
    /// comparing this end against nothing. `group` is for patterns whose group 1 is not the value —
    /// e.g. a backreferenced opening quote.
    private func capture(_ source: String, _ pattern: String, _ what: String,
                         group: Int = 1) throws -> String {
        let re = try NSRegularExpression(pattern: pattern, options: [.dotMatchesLineSeparators])
        guard let match = re.firstMatch(in: source, range: NSRange(source.startIndex..., in: source)),
              match.numberOfRanges > group, let range = Range(match.range(at: group), in: source) else {
            throw ParityError.notDeclared(what: what, file: Self.webPanel)
        }
        return String(source[range])
    }

    private static let swiftJudgment = "src/macos/OrbitKit/Sources/OrbitKit/App/TaskJudgment.swift"
    private static let swiftReopen = "src/macos/OrbitKit/Sources/OrbitKit/App/TaskReopen.swift"

    private func swift(_ relative: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relative)
        guard let text = try? String(contentsOf: url, encoding: .utf8) else { throw ParityError.missing(relative) }
        return text
    }

    /// `const NAME = englishT('ns.key');` — the catalog key a web declaration is drawn from.
    private func declaredKey(_ web: String, _ declaration: String) throws -> String {
        try capture(web, "const \(declaration) = englishT\\('([a-z]+\\.[A-Za-z0-9]+)'\\);", declaration)
    }

    /// `ns.key` → the Swift constant's spelling, `OrbitL10n.Ns.key`.
    private func swiftName(_ key: String) -> String {
        let parts = key.split(separator: ".")
        return "OrbitL10n.\(parts[0].prefix(1).uppercased() + parts[0].dropFirst()).\(parts[1])"
    }

    /// The button label and the two card strings, one declaration each: the same catalog key at
    /// both ends, and the same English through it.
    func testTheGateLabelsAreTheBrowsersDeclarations() throws {
        let web = try flat()
        let native = try swift(Self.swiftJudgment)
        let pairs: [(what: String, declaration: String, mine: String)] = [
            ("the header button on a row with no work of its own", "GATE_ACTION_LABEL",
             TaskJudgmentCopy.gateActionLabel),
            ("the chip under such a row's title", "GATE_CHIP", TaskJudgmentCopy.gateChip),
            ("the check card's heading", "VERIFIER_CARD_HEADING", TaskJudgmentCopy.verifierCardHeading),
            ("the way into the check", "VERIFIER_CARD_ENTRY", TaskJudgmentCopy.verifierCardEntry),
        ]
        for pair in pairs {
            let key = try declaredKey(web, pair.declaration)
            XCTAssertTrue(native.contains(swiftName(key)), "\(pair.what): TaskJudgment.swift no longer reads \(key)")
            XCTAssertEqual(pair.mine, OrbitL10n(.en).t(key),
                           "\(pair.what) drifted — first is this client's, second is \(key) behind "
                               + "\(pair.declaration) in \(Self.webPanel).")
        }
        let zh = OrbitL10n(.zhHans).taskJudgment
        for (chinese, english) in [(zh.gateActionLabel, TaskJudgmentCopy.gateActionLabel), (zh.gateChip, TaskJudgmentCopy.gateChip),
                                   (zh.verifierCardHeading, TaskJudgmentCopy.verifierCardHeading),
                                   (zh.verifierCardEntry, TaskJudgmentCopy.verifierCardEntry),
                                   (zh.verifierCardEmpty, TaskJudgmentCopy.verifierCardEmpty)] {
            XCTAssertNotEqual(chinese, english)
        }
        XCTAssertEqual(zh.gateChip, OrbitL10n(.zhHans).t(OrbitL10n.Projects.taskGateChip))
    }

    /// A `Record<…>` of catalog keys, entry by entry.
    private func keyEntries(_ source: String, _ declaration: String) throws -> [String: String] {
        // The block ends at its first closing brace on a line of its own: `};` or `} as const …;`.
        let block = try capture(source, "const \(declaration)[^=]*= \\{(.*?)\\n\\}", declaration)
        let re = try NSRegularExpression(pattern: "\\b([A-Z_]+):\\s*'([a-z]+\\.[A-Za-z0-9]+)',")
        var found: [String: String] = [:]
        for match in re.matches(in: block, range: NSRange(block.startIndex..., in: block)) {
            guard let key = Range(match.range(at: 1), in: block), let value = Range(match.range(at: 2), in: block) else { continue }
            found[String(block[key])] = String(block[value])
        }
        guard !found.isEmpty else { throw ParityError.notDeclared(what: "any entry of \(declaration)", file: Self.webPanel) }
        return found
    }

    /// The judgment chips, criterion for criterion: naming a method nobody declared, or wording one
    /// differently, is the panel telling two sets of readers different things about the same row.
    func testTheJudgmentChipsAreTheBrowsersChips() throws {
        let theirs = try keyEntries(try flat(), "COMPLETION_CRITERION_CHIP")
        XCTAssertEqual(TaskJudgmentCopy.completionCriterionChipKey, theirs,
                       "the completion-method chips drifted — first is this client's keys, second is "
                           + "COMPLETION_CRITERION_CHIP in \(Self.webPanel). A criterion with no chip "
                           + "here is a row this client describes as settled by nobody.")
        XCTAssertEqual(TaskJudgmentCopy.completionCriterionChip["EXECUTABLE"], "Judged by · its acceptance command")
        let zh = OrbitL10n(.zhHans).taskJudgment.completionCriterionChip
        for (criterion, english) in TaskJudgmentCopy.completionCriterionChip {
            XCTAssertNotEqual(zh[criterion], english, criterion)
        }
    }

    /// What the check is doing, state for state — the hint under the button, and the empty state the
    /// card shows a row whose check has not been filed yet.
    func testTheVerifierHintsAreTheBrowsersHints() throws {
        let web = try flat()
        let theirs = try keyEntries(web, "VERIFICATION_SUBJECT_HINT")
        XCTAssertEqual(TaskJudgmentCopy.verificationSubjectHintKey, theirs,
                       "the verifier-state hints drifted — first is this client's keys, second is "
                           + "VERIFICATION_SUBJECT_HINT in \(Self.webPanel).")
        // The card's empty state is the browser's own alias of the MISSING sentence, so the two
        // places a reader is sent from cannot disagree about there being no check.
        XCTAssertTrue(web.contains("VERIFIER_CARD_EMPTY = englishT(VERIFICATION_SUBJECT_HINT.MISSING);"))
        XCTAssertEqual(TaskJudgmentCopy.verifierCardEmpty, TaskJudgmentCopy.verificationSubjectHint["MISSING"])
        XCTAssertEqual(TaskJudgmentCopy.verificationSubjectHint["PENDING"],
                       "The verification task is filed, and has not concluded yet.")
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(TaskJudgment.gateHint("RUNNING", l10n: zh), zh.t(OrbitL10n.Projects.taskGateRunning))
        XCTAssertEqual(TaskJudgment.gateHint("SOMETHING_NEW", l10n: zh), zh.t(OrbitL10n.Projects.taskGatePending))
        XCTAssertNotEqual(TaskJudgment.gateHint("RUNNING", l10n: zh), TaskJudgment.gateHint("RUNNING"))
    }

    /// The card's three words for what the check concluded. The browser writes them inline in
    /// `verifierOutcome`, so they are read out of its body rather than off a declaration.
    func testTheCardsOutcomesAreTheBrowsersWords() throws {
        let web = try flat()
        let body = try capture(web, "export function verifierOutcome\\((.*?)\\n\\}", "verifierOutcome")
        let theirs = Set(try NSRegularExpression(pattern: "label: t\\('([a-z]+\\.[A-Za-z0-9]+)'\\),")
            .matches(in: body, range: NSRange(body.startIndex..., in: body))
            .compactMap { match -> String? in
                guard match.numberOfRanges > 1, let range = Range(match.range(at: 1), in: body) else {
                    return nil
                }
                return String(body[range])
            })
        guard !theirs.isEmpty else {
            throw ParityError.notDeclared(what: "any outcome label", file: Self.webPanel)
        }
        XCTAssertEqual(theirs, ["projects.taskVerifierPass", "projects.taskVerifierFail", "common.statusOpen"])
        let native = try swift(Self.swiftJudgment)
        for key in theirs { XCTAssertTrue(native.contains(swiftName(key)), "TaskJudgment.swift no longer reads \(key)") }
        XCTAssertEqual(Set(VerifierOutcome.allCases.map(\.label)), Set(theirs.map { OrbitL10n(.en).t($0) }),
                       "the check card's outcome words drifted — first is this client's, second is "
                           + "what verifierOutcome returns in \(Self.webPanel).")
        XCTAssertEqual(Set(VerifierOutcome.allCases.map(\.label)), ["PASS", "FAIL", "Open"])
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(VerifierOutcome.open.label(zh), zh.t(OrbitL10n.Common.statusOpen))
        XCTAssertNotEqual(VerifierOutcome.open.label(zh), VerifierOutcome.open.label)
    }

    /// The way back from a status already written: the button, the question's two labels, and the
    /// three sentences the question is made of. The conditional sentences are compared like the
    /// rest — which one a reader gets is a fact about the row in front of them, not a freedom each
    /// client gets — and what makes each of them appear is held by `TaskReopenTests` here and by the
    /// browser's own `reopenParagraphs`.
    ///
    /// Deliberately NOT compared, and why: the browser toasts `Task reopened` when the write lands,
    /// and no task mutation in this app toasts — the row redrawing is the answer here. The
    /// dismiss label is per-client too (`Back` on the web's modal, `Cancel` on a native dialog),
    /// and the question's title is the browser's own declaration rather than a sentence it shares.
    func testTheReopenCopyIsTheBrowsersCopy() throws {
        let web = try flat()
        let native = try swift(Self.swiftReopen)
        let pairs: [(what: String, declaration: String, mine: String)] = [
            ("the header button", "REOPEN_ACTION_LABEL", TaskReopenCopy.actionLabel),
            ("the question's title", "REOPEN_MODAL_TITLE", TaskReopenCopy.modalTitle),
            ("the question's confirm", "REOPEN_MODAL_OK", TaskReopenCopy.modalOK),
            ("what the write does", "REOPEN_MODAL_BODY", TaskReopenCopy.modalBody),
            ("the project sentence", "REOPEN_MODAL_PROJECT", TaskReopenCopy.modalProject),
            ("the supersession sentence", "REOPEN_MODAL_RETIRED", TaskReopenCopy.modalRetired),
        ]
        for pair in pairs {
            let key = try declaredKey(web, pair.declaration)
            XCTAssertTrue(native.contains(swiftName(key)), "\(pair.what): TaskReopen.swift no longer reads \(key)")
            XCTAssertEqual(pair.mine, OrbitL10n(.en).t(key),
                           "\(pair.what) drifted — first is this client's, second is \(key) behind "
                               + "\(pair.declaration) in \(Self.webPanel).")
        }
        XCTAssertEqual(TaskReopenCopy.modalOK, "Reopen")
        let zh = OrbitL10n(.zhHans)
        let paragraphs = TaskReopen.paragraphs(projectId: "p", terminalReason: "SUPERSEDED", l10n: zh)
        XCTAssertEqual(paragraphs, [zh.t(OrbitL10n.Projects.taskReopenExplain), zh.t(OrbitL10n.Projects.taskReopenProject),
                                    zh.t(OrbitL10n.Projects.taskReopenRetired)])
        XCTAssertNotEqual(paragraphs, TaskReopen.paragraphs(projectId: "p", terminalReason: "SUPERSEDED"))
    }
}
