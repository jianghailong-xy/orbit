import Foundation
import XCTest
@testable import OrbitKit

/// A workspace write's card says the web card's words, and the SwiftUI card is drawn from them. There is
/// no compiler between a SwiftUI view and a browser bundle, and SwiftUI does not build on Linux, so both
/// are asserted over the source, as `DeleteCardCopyParityTests` does.
final class WorkspaceWriteCardCopyParityTests: XCTestCase {

    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String {
            "\(path) wasn't found above this test. If it moved, point this check at its new home — "
                + "don't delete the check."
        }
    }

    /// Found by walking up from this file; never a skip, so the check can't go quiet when a file moves.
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

    func testTheCardSaysTheWordsTheWebCardSays() throws {
        try ApprovalCopyParity.assertShared([
            "approvalSaveChanges", "approvalCreateIt", "approvalWorkspaceVariables", "approvalWorkspaceNoVariables",
            "approvalWorkspaceVariablesRemoved", "approvalWorkspaceNote", "approvalWorkspaceCleared", "approvalWorkspaceDirectory",
            "approvalWorkspaceBaseInstructions", "approvalWorkspaceRuntimeInstructions", "approvalWorkspaceRunner",
            "approvalWorkspaceWorktree", "approvalWorkspaceWorktreeOn", "approvalWorkspaceWorktreeOff", "approvalWorkspaceName",
            "approvalWorkspaceDescription", "approvalWorkspaceMergeTarget",
        ])
        let web = try source("src/web/src/components/ApprovalPanel.tsx")
        XCTAssertTrue(web.contains("'\(Approvals.decliningPrefix(toolName: "orbit_agent_update"))'"), "the decline drifted")
        for (english, key) in [(Approvals.workspaceVariables, OrbitL10n.Sessions.approvalWorkspaceVariables),
                               (Approvals.workspaceNoVariables, OrbitL10n.Sessions.approvalWorkspaceNoVariables),
                               (Approvals.workspaceVariablesRemoved, OrbitL10n.Sessions.approvalWorkspaceVariablesRemoved),
                               (Approvals.workspaceWriteNote, OrbitL10n.Sessions.approvalWorkspaceNote)] {
            ApprovalCopyParity.assertTranslated(english) { $0.l10n.t(key) }
        }
    }

    func testTheFieldsReadAsTheyDidAndHaveChineseOfTheirOwn() throws {
        for (tool, worktree) in [("orbit_agent_update", true), ("orbit_agent_update", false), ("orbit_agent_create", true)] {
            let input: JSONValue = .object([
                "name": .string("web"), "runner": .object(["name": .string("mini")]),
                "changes": .object([
                    "workDir": .string("/srv/web"), "systemPrompt": .string(""), "appendSystemPrompt": .string("Cleared"),
                    "runner": .object(["name": .string("mini")]), "enableWorktree": .bool(worktree), "name": .string("web2"),
                    "description": .string("d"), "defaultMergeTarget": .string("main"),
                ]),
            ])
            let card = try XCTUnwrap(Approvals.workspaceWritePreview(toolName: tool, from: input))
            ApprovalCopyParity.assertTranslated(card.heading) { $0.heading(card) }
            ApprovalCopyParity.assertTranslated(card.action) { $0.action(card) }
            ApprovalCopyParity.assertTranslated(card.status) { $0.workspaceStatus(input) }
            XCTAssertEqual(ApprovalWords(OrbitL10n(.en)).fields(card, input: input), card.fields)
            let zh = ApprovalWords(ApprovalCopyParity.zh).fields(card, input: input)
            for (native, english) in zip(zh, card.fields) { XCTAssertNotEqual(native.caption, english.caption) }
            // What the write sets is shown as it is, a value that reads like the app's own word included.
            XCTAssertEqual(zh[0].value, "/srv/web")
            XCTAssertEqual(zh[1].value, ApprovalCopyParity.zh.t(OrbitL10n.Sessions.approvalWorkspaceCleared))
            XCTAssertEqual(zh[2].value, "Cleared")
        }
    }

    func testTheCardKeysTheToolsTheServerFilesTheCardsUnder() throws {
        let server = try source("src/apiserver/src/sessions/workspace-write-card-values.ts")
        XCTAssertTrue(Approvals.isWorkspaceCreate(toolName: "orbit_agent_create"))
        XCTAssertTrue(Approvals.isWorkspaceUpdate(toolName: "orbit_agent_update"))
        XCTAssertTrue(server.contains("WORKSPACE_CREATE_APPROVAL_TOOL_NAME = 'orbit_agent_create'"))
        XCTAssertTrue(server.contains("WORKSPACE_UPDATE_APPROVAL_TOOL_NAME = 'orbit_agent_update'"))
    }

    func testTheToolCardDrawsThePreviewAndAnswersInItsWords() throws {
        let card = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ApprovalCards.swift")
        for wire in [
            "Approvals.workspaceWritePreview(toolName: approval.toolName ?? \"\", from: $0)",
            "} else if let writing {",
            "title: words.heading(writing)",
            "Text(writing.name)",
            "Text(words.workspaceStatus(approval.input))",
            "workspaceWriteBlock(workDir)",
            "ForEach(env) { workspaceWriteBlock($0.line) }",
            "CardCaption(l10n.t(OrbitL10n.Sessions.approvalWorkspaceVariables))",
            "Text(l10n.t(OrbitL10n.Sessions.approvalWorkspaceNoVariables))",
            "CardCaption(l10n.t(OrbitL10n.Sessions.approvalWorkspaceVariablesRemoved))",
            "ForEach(words.fields(writing, input: approval.input))",
            "Text(l10n.t(OrbitL10n.Sessions.approvalWorkspaceNote))",
            "if let writing { return words.action(writing) }",
            "if let writing { return writing.declineName }",
            "Approvals.workspaceWriteRawInput(toolName: approval.toolName ?? \"\", from: $0)",
        ] {
            XCTAssertTrue(card.contains(wire), "ApprovalCards.swift no longer has \(wire.debugDescription)")
        }
    }
}
