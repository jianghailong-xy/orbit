import Foundation
import XCTest
@testable import OrbitKit

/// The two clients say the same words on the card that asks to create one task, and this is the
/// tripwire that keeps them saying them.
///
/// The card was rebuilt around the batch card's skeleton — its header became a count, its two long
/// fields became folds, and its acceptance criteria began sharing the fold the owner-confirmation
/// card already puts over a run's report. Every one of those is a phrase a person reads on a phone
/// and on the web in the same minute, and with no compiler between a SwiftUI view and a browser
/// bundle the only thing that can compare them is a test that reads the browser's source.
///
/// Compared by the catalog key both ends draw the words from. The fold's noun picks the key: a project's goal is never
/// called a description, on either end.
final class CreateCardCopyParityTests: XCTestCase {

    private static let webCard = "src/web/src/components/ApprovalPanel.tsx"

    /// The repo root, found by walking up from this file until the web card is under foot — not a
    /// fixed number of `..` hops, because the depth of this file is not the thing being asserted.
    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(
                atPath: dir.appendingPathComponent(Self.webCard).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        // Deliberately a failure and not an `XCTSkip`: a check that quietly opts out reports green
        // on exactly the day the thing it watches went missing.
        throw ParityError.noRepo
    }

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case noFile(String)
        var description: String {
            switch self {
            case .noRepo:
                return "\(CreateCardCopyParityTests.webCard) was not found above this test file. "
                    + "OrbitKit's create card is one half of a pair; if the web half moved, move this "
                    + "check with it rather than deleting it."
            case .noFile(let path):
                return "\(path) was not found in the repository. The create card's words reach both "
                    + "clients from it; if it moved, move this check with it."
            }
        }
    }

    /// One web source with its string literals put back together — TypeScript wraps a long sentence
    /// as `'…' + '…'` across lines, and where that wrap falls is formatting while the words are the
    /// contract.
    private func flat(_ relativePath: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relativePath)
        guard let source = try? String(contentsOf: url, encoding: .utf8) else {
            throw ParityError.noFile(relativePath)
        }
        return source
            .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*['`]", with: "= '", options: .regularExpression)
    }

    private func assertContains(_ web: String, _ needle: String, _ what: String,
                               file: StaticString = #filePath, line: UInt = #line) {
        XCTAssertTrue(web.contains(needle),
                      "\(what) drifted: the web end no longer contains \(needle.debugDescription)",
                      file: file, line: line)
    }

    private func create(project: Bool) throws -> CreateApprovalPreview {
        try XCTUnwrap(Approvals.createPreview(toolName: project ? "orbit_project_create" : "orbit_task_create",
                                              from: .object(["title": .string("Backfill")])))
    }

    // MARK: the words on the card

    func testTheCardReadsTheWebCardsKeys() throws {
        try ApprovalCopyParity.assertShared([
            "approvalCreateDoneWhen", "approvalCreateAndStart", "approvalCreateCriteriaConfirmedAtStart", "approvalCreateIt",
            "approvalCreateFoldGoal", "approvalCreateFoldDescription", "approvalCreateHideGoal", "approvalCreateHideDescription",
            "approvalBatchInto", "approvalShowAll", "approvalImpactStarting", "approvalImpactWaiting", "approvalImpactManual",
            "approvalImpactCannotRun",
        ])
        // The noun is what the two ends agree to call the field.
        assertContains(try flat(Self.webCard), "? 'goal' : 'description'", "the noun the fold names")
        assertContains(try flat(Self.webCard), "create-criteria-note\">{t('sessions.approvalCreateCriteriaConfirmedAtStart')}</p>",
                       "the note that the criteria are confirmed when the project starts, drawn")
    }

    func testTheEnglishIsWhatItWasAndChineseHasItsOwn() throws {
        let task = try create(project: false), project = try create(project: true)
        ApprovalCopyParity.assertTranslated(Approvals.createHeading) { $0.heading(task) }
        ApprovalCopyParity.assertTranslated("Create project “Backfill”?") { $0.heading(project) }
        ApprovalCopyParity.assertTranslated("new task") { $0.badge(task) }
        ApprovalCopyParity.assertTranslated("new project") { $0.badge(project) }
        ApprovalCopyParity.assertTranslated(Approvals.createFold("description", 12)) { $0.foldLabel(task, open: false, chars: 12) }
        ApprovalCopyParity.assertTranslated(Approvals.createFoldHide("description")) { $0.foldLabel(task, open: true, chars: 12) }
        ApprovalCopyParity.assertTranslated(Approvals.createFold("goal", 12)) { $0.foldLabel(project, open: false, chars: 12) }
        ApprovalCopyParity.assertTranslated(Approvals.createFoldHide("goal")) { $0.foldLabel(project, open: true, chars: 12) }
        for (english, key) in [(Approvals.createDoneWhen, OrbitL10n.Sessions.approvalCreateDoneWhen),
                               (Approvals.createAndStartAction, OrbitL10n.Sessions.approvalCreateAndStart),
                               (Approvals.createCriteriaConfirmedAtStart, OrbitL10n.Sessions.approvalCreateCriteriaConfirmedAtStart)] {
            ApprovalCopyParity.assertTranslated(english) { $0.l10n.t(key) }
        }
    }

    func testBothEndsFoldTheCriteriaAtTheOwnerCardsCeiling() throws {
        let web = try flat(Self.webCard)

        // One number, in the file that already owns it: the create card reuses the ceiling the
        // owner-confirmation card folds a run's report at rather than declaring a second one, and
        // this is what stops a second one appearing under a different name.
        assertContains(web, "REPORT_CLAMP", "the ceiling the criteria is folded at")
        assertContains(try flat("src/web/src/components/OwnerConfirmationCard.tsx"),
                       "const REPORT_CLAMP = \(OwnerConfirmations.reportClamp);",
                       "the ceiling itself")
    }
}
