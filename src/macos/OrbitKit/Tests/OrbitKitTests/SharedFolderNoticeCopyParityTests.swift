import Foundation
import XCTest
@testable import OrbitKit

/// The worktree bar's notice for a session without a worktree says what web's says: the notice and
/// Initialize git…'s confirmation (`SessionOutputs.tsx`'s `SharedFolderNotice` and
/// `InitializeGitSteps`), and the toasts its two answers end in (`WorkspaceView.tsx`'s `enableIsoMut`
/// and `keepSharedMut`). Web draws each from a catalog key (`sessions.consoleSharedFolder*`), whose English
/// is what this client says. The clients share no compiler, so this reads web's source. A missing
/// counterpart is a FAILURE, never an `XCTSkip`.
final class SharedFolderNoticeCopyParityTests: XCTestCase {

    private static let outputs = "src/web/src/components/SessionOutputs.tsx"
    private static let workspace = "src/web/src/components/WorkspaceView.tsx"

    private typealias Notice = WorktreeBarLogic.SharedFolderNotice

    private struct Missing: Error, CustomStringConvertible {
        let file: String
        var description: String {
            "\(file) was not found above this test file. The native notice is one half of a pair; if the "
                + "other half moved, move this check with it rather than deleting it."
        }
    }

    /// The source with every run of whitespace read as one space: its keys are the contract, not its wrapping.
    private func web(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
                    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(file: relative)
    }

    private func assertSays(_ web: String, _ literal: String, in file: String, line: UInt = #line) {
        XCTAssertTrue(web.contains(literal), "\(file) no longer says \(literal)", line: line)
    }

    /// A word's English and its Chinese, which must not be the English again.
    private func english(_ key: String, _ args: [String: OrbitL10n.Argument] = [:], line: UInt = #line) -> String {
        let en = OrbitL10n(.en).t(key, args)
        XCTAssertNotEqual(OrbitL10n(.zhHans).t(key, args), en, "\(key) has no Chinese", line: line)
        return en
    }

    private func text(_ headline: (lead: String, path: String?, tail: String)) -> String {
        headline.lead + (headline.path ?? "") + headline.tail
    }

    /// The headlines are web's messages with the folder in its place, and in web's words without one.
    func testTheHeadlinesAreWebs() throws {
        let web = try web(Self.outputs)
        assertSays(web, "segments(notGit ? 'sessions.consoleSharedFolderNotGit' : 'sessions.consoleSharedFolderNoBranch', { folder: path })",
                   in: Self.outputs)
        assertSays(web, "t(notGit ? 'sessions.consoleSharedFolderNotGitHere' : 'sessions.consoleSharedFolderNoBranchHere')",
                   in: Self.outputs)

        let folder = "/Users/alex/notes"
        XCTAssertEqual(text(Notice.notGit.headline(workDir: folder)),
                       english(OrbitL10n.Sessions.consoleSharedFolderNotGit, ["folder": .text(folder)]))
        XCTAssertEqual(text(Notice.noBranch.headline(workDir: folder)),
                       english(OrbitL10n.Sessions.consoleSharedFolderNoBranch, ["folder": .text(folder)]))
        XCTAssertEqual(text(Notice.notGit.headline(workDir: nil)), english(OrbitL10n.Sessions.consoleSharedFolderNotGitHere))
        XCTAssertEqual(text(Notice.noBranch.headline(workDir: nil)), english(OrbitL10n.Sessions.consoleSharedFolderNoBranchHere))
    }

    func testTheSecondLineButtonAndCloseAreWebs() throws {
        let web = try web(Self.outputs)
        assertSays(web, "t(notGit ? 'sessions.consoleSharedFolderNotGitDetail' : 'sessions.consoleSharedFolderNoBranchDetail')",
                   in: Self.outputs)
        assertSays(web, "{t('sessions.consoleSharedFolderInitialize')}", in: Self.outputs)
        assertSays(web, "aria-label={t(notGit ? 'sessions.consoleSharedFolderKeep' : 'sessions.consoleSharedFolderHide')}",
                   in: Self.outputs)
        assertSays(web, "content={t(notGit ? 'sessions.consoleSharedFolderKeepHelp' : 'sessions.consoleSharedFolderHide')}",
                   in: Self.outputs)
        XCTAssertEqual(Notice.notGit.detail, english(OrbitL10n.Sessions.consoleSharedFolderNotGitDetail))
        XCTAssertEqual(Notice.noBranch.detail, english(OrbitL10n.Sessions.consoleSharedFolderNoBranchDetail))
        XCTAssertEqual(WorktreeBarLogic.initializeGit, english(OrbitL10n.Sessions.consoleSharedFolderInitialize))
        XCTAssertEqual(Notice.notGit.closeLabel, english(OrbitL10n.Sessions.consoleSharedFolderKeep))
        XCTAssertEqual(Notice.notGit.closeHelp, english(OrbitL10n.Sessions.consoleSharedFolderKeepHelp))
        XCTAssertEqual(Notice.noBranch.closeLabel, english(OrbitL10n.Sessions.consoleSharedFolderHide))
        XCTAssertEqual(Notice.noBranch.closeHelp, Notice.noBranch.closeLabel)
    }

    /// The confirmation is `InitializeGitSteps` in plain text: the folder, the sentence that names the
    /// workspace, the three steps as bullets and the closing paragraph.
    func testTheConfirmationIsWebsStepsInPlainText() throws {
        let web = try web(Self.outputs)
        assertSays(web, "workspace ? t('sessions.consoleSharedFolderWillIn', { workspace }) : t('sessions.consoleSharedFolderWillHere')",
                   in: Self.outputs)
        for key in [OrbitL10n.Sessions.consoleSharedFolderStepInit, OrbitL10n.Sessions.consoleSharedFolderStepIgnore] {
            assertSays(web, "<li>{renderSegments(segments('\(key)')", in: Self.outputs)
        }
        assertSays(web, "<li>{t('sessions.consoleSharedFolderStepCommit')}</li>", in: Self.outputs)
        assertSays(web, "<p>{t('sessions.consoleSharedFolderAfter')}</p>", in: Self.outputs)

        let steps = [
            "• " + english(OrbitL10n.Sessions.consoleSharedFolderStepInit),
            "• " + english(OrbitL10n.Sessions.consoleSharedFolderStepIgnore),
            "• " + english(OrbitL10n.Sessions.consoleSharedFolderStepCommit),
            english(OrbitL10n.Sessions.consoleSharedFolderAfter),
        ]
        func lines(_ workDir: String?, _ workspace: String?) -> [String] {
            WorktreeBarLogic.initializeGitMessage(workDir: workDir, workspaceName: workspace).split(separator: "\n").map(String.init)
        }
        XCTAssertEqual(lines("/Users/alex/notes", "notes"),
                       ["/Users/alex/notes", english(OrbitL10n.Sessions.consoleSharedFolderWillIn, ["workspace": "notes"])] + steps)
        XCTAssertEqual(lines(nil, nil), [english(OrbitL10n.Sessions.consoleSharedFolderWillHere)] + steps)

        let view = try self.web(Self.workspace)
        assertSays(view, "title: t('sessions.consoleSharedFolderConfirmTitle')", in: Self.workspace)
        assertSays(view, "confirmText: t('sessions.consoleSharedFolderConfirm')", in: Self.workspace)
        XCTAssertEqual(WorktreeBarLogic.initializeGitTitle, english(OrbitL10n.Sessions.consoleSharedFolderConfirmTitle))
        XCTAssertEqual(WorktreeBarLogic.initializeGitConfirm, english(OrbitL10n.Sessions.consoleSharedFolderConfirm))
    }

    func testTheToastsAreWebs() throws {
        let web = try web(Self.workspace)
        assertSays(web, "t('sessions.consoleSharedFolderGitQueued')", in: Self.workspace)
        assertSays(web, "t('sessions.consoleSharedFolderGitFailed')", in: Self.workspace)
        XCTAssertEqual(WorktreeBarLogic.gitSetupQueued, english(OrbitL10n.Sessions.consoleSharedFolderGitQueued))
        XCTAssertEqual(WorktreeBarLogic.gitSetupFailed, english(OrbitL10n.Sessions.consoleSharedFolderGitFailed))

        assertSays(web, "? t('sessions.consoleSharedFolderIsolationOff', { workspace: ws.name }) : t('sessions.consoleSharedFolderIsolationOffHere')",
                   in: Self.workspace)
        XCTAssertEqual(WorktreeBarLogic.worktreeIsolationOff(workspaceName: "notes"),
                       english(OrbitL10n.Sessions.consoleSharedFolderIsolationOff, ["workspace": "notes"]))
        XCTAssertEqual(WorktreeBarLogic.worktreeIsolationOff(workspaceName: nil),
                       english(OrbitL10n.Sessions.consoleSharedFolderIsolationOffHere))
        assertSays(web, "detail: t('sessions.consoleSharedFolderIsolationOffDetail')", in: Self.workspace)
        XCTAssertEqual(WorktreeBarLogic.worktreeIsolationOffDetail, english(OrbitL10n.Sessions.consoleSharedFolderIsolationOffDetail))

        // The ✕'s own failure, and its Undo's.
        assertSays(web, "t(on ? 'sessions.consoleSharedFolderOnFailed' : 'sessions.consoleSharedFolderOffFailed')", in: Self.workspace)
        XCTAssertEqual(WorktreeBarLogic.worktreeIsolationOnFailed, english(OrbitL10n.Sessions.consoleSharedFolderOnFailed))
        XCTAssertEqual(WorktreeBarLogic.worktreeIsolationOffFailed, english(OrbitL10n.Sessions.consoleSharedFolderOffFailed))
    }

    /// The same notice in Chinese: the folder kept apart wherever the sentence puts it, and every word from the
    /// catalog key web draws.
    func testTheNoticeSpeaksTheUILanguage() {
        let zh = OrbitL10n(.zhHans)
        let folder = "/Users/alex/notes"
        let notGit = Notice.notGit.headline(workDir: folder, l10n: zh)
        XCTAssertEqual(notGit.path, folder)
        XCTAssertEqual(text(notGit), zh.t(OrbitL10n.Sessions.consoleSharedFolderNotGit, ["folder": .text(folder)]))
        XCTAssertEqual(text(Notice.noBranch.headline(workDir: folder, l10n: zh)),
                       zh.t(OrbitL10n.Sessions.consoleSharedFolderNoBranch, ["folder": .text(folder)]))
        XCTAssertEqual(text(Notice.notGit.headline(workDir: nil, l10n: zh)), zh.t(OrbitL10n.Sessions.consoleSharedFolderNotGitHere))
        XCTAssertEqual(Notice.notGit.detail(l10n: zh), zh.t(OrbitL10n.Sessions.consoleSharedFolderNotGitDetail))
        XCTAssertEqual(Notice.noBranch.closeLabel(l10n: zh), zh.t(OrbitL10n.Sessions.consoleSharedFolderHide))
        XCTAssertEqual(Notice.notGit.closeHelp(l10n: zh), zh.t(OrbitL10n.Sessions.consoleSharedFolderKeepHelp))
        XCTAssertEqual(WorktreeBarLogic.initializeGit(l10n: zh), zh.t(OrbitL10n.Sessions.consoleSharedFolderInitialize))
        XCTAssertEqual(WorktreeBarLogic.initializeGitTitle(l10n: zh), zh.t(OrbitL10n.Sessions.consoleSharedFolderConfirmTitle))
        XCTAssertEqual(WorktreeBarLogic.initializeGitConfirm(l10n: zh), zh.t(OrbitL10n.Sessions.consoleSharedFolderConfirm))
        let message = WorktreeBarLogic.initializeGitMessage(workDir: folder, workspaceName: "notes", l10n: zh)
            .split(separator: "\n").map(String.init)
        XCTAssertEqual(message, [folder, zh.t(OrbitL10n.Sessions.consoleSharedFolderWillIn, ["workspace": "notes"]),
                                 "• " + zh.t(OrbitL10n.Sessions.consoleSharedFolderStepInit),
                                 "• " + zh.t(OrbitL10n.Sessions.consoleSharedFolderStepIgnore),
                                 "• " + zh.t(OrbitL10n.Sessions.consoleSharedFolderStepCommit),
                                 zh.t(OrbitL10n.Sessions.consoleSharedFolderAfter)])
        XCTAssertEqual(WorktreeBarLogic.gitSetupQueued(l10n: zh), zh.t(OrbitL10n.Sessions.consoleSharedFolderGitQueued))
        XCTAssertEqual(WorktreeBarLogic.gitSetupFailed(l10n: zh), zh.t(OrbitL10n.Sessions.consoleSharedFolderGitFailed))
        XCTAssertEqual(WorktreeBarLogic.worktreeIsolationOff(workspaceName: "notes", l10n: zh),
                       zh.t(OrbitL10n.Sessions.consoleSharedFolderIsolationOff, ["workspace": "notes"]))
        XCTAssertEqual(WorktreeBarLogic.worktreeIsolationOff(workspaceName: nil, l10n: zh),
                       zh.t(OrbitL10n.Sessions.consoleSharedFolderIsolationOffHere))
        XCTAssertEqual(WorktreeBarLogic.worktreeIsolationOffDetail(l10n: zh),
                       zh.t(OrbitL10n.Sessions.consoleSharedFolderIsolationOffDetail))
        XCTAssertEqual(WorktreeBarLogic.worktreeIsolationOnFailed(l10n: zh), zh.t(OrbitL10n.Sessions.consoleSharedFolderOnFailed))
        XCTAssertEqual(WorktreeBarLogic.worktreeIsolationOffFailed(l10n: zh), zh.t(OrbitL10n.Sessions.consoleSharedFolderOffFailed))
        XCTAssertNotEqual(WorktreeBarLogic.gitSetupQueued(l10n: zh), WorktreeBarLogic.gitSetupQueued)
    }
}
