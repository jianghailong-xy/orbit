import Foundation
import XCTest
@testable import OrbitKit

/// The delete cards say the web card's words, and the SwiftUI card is drawn from them. There is no
/// compiler between a SwiftUI view and a browser bundle, and SwiftUI does not build on Linux, so both
/// are asserted over the source, as `CreateCardCopyParityTests` and `BatchReviewWiringTests` do.
final class DeleteCardCopyParityTests: XCTestCase {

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
            "approvalDeleteIt", "approvalDeleteGoesWith", "approvalDeleteNoWorkspaces", "approvalDeleteRunnerNote",
            "approvalDeleteWorkspaceNote", "approvalOnNoRunner", "approvalOnRunner",
        ])
        let web = try source("src/web/src/components/ApprovalPanel.tsx")
        XCTAssertTrue(web.contains("'\(Approvals.decliningPrefix(toolName: "orbit_runner_delete"))'"), "the decline drifted")
        for (english, key) in [(Approvals.deleteAction, OrbitL10n.Sessions.approvalDeleteIt),
                               (Approvals.deleteGoesWith, OrbitL10n.Sessions.approvalDeleteGoesWith),
                               (Approvals.deleteNoWorkspaces, OrbitL10n.Sessions.approvalDeleteNoWorkspaces)] {
            ApprovalCopyParity.assertTranslated(english) { $0.l10n.t(key) }
        }
    }

    func testTheFactsReadAsTheyDidAndHaveChineseOfTheirOwn() throws {
        let nowMs: Int64 = 1_790_000_000_000
        let seen = RelativeTime.isoString(from: Date(timeIntervalSince1970: Double(nowMs) / 1_000 - 7_200))
        for (tool, input) in [
            ("orbit_runner_delete", ["name": .string("mini"), "online": .bool(true)]),
            ("orbit_runner_delete", ["name": .string("mini"), "lastHeartbeatAt": .string(seen)]),
            ("orbit_runner_delete", ["name": .string("mini")]),
            ("orbit_agent_delete", ["name": .string("web"), "runner": .object(["name": .string("mini")])]),
            ("orbit_agent_delete", ["name": .string("web")]),
        ] as [(String, [String: JSONValue])] {
            let card = try XCTUnwrap(Approvals.deletePreview(toolName: tool, from: .object(input), nowMs: nowMs))
            ApprovalCopyParity.assertTranslated(card.heading) { $0.heading(card) }
            ApprovalCopyParity.assertTranslated(card.noun) { $0.badge(card) }
            ApprovalCopyParity.assertTranslated(card.note) { $0.note(card) }
            ApprovalCopyParity.assertTranslated(card.status) {
                $0.deleteStatus(.object(input), isRunner: card.isRunner, nowMs: nowMs)
            }
        }
    }

    func testTheCardKeysTheToolsTheServerFilesTheCardsUnder() throws {
        let server = try source("src/apiserver/src/runner-api/runner-delete-approval.ts")
        XCTAssertTrue(Approvals.isRunnerDelete(toolName: "orbit_runner_delete"))
        XCTAssertTrue(Approvals.isWorkspaceDelete(toolName: "orbit_agent_delete"))
        XCTAssertTrue(server.contains("RUNNER_DELETE_APPROVAL_TOOL_NAME = 'orbit_runner_delete'"))
        XCTAssertTrue(server.contains("WORKSPACE_DELETE_APPROVAL_TOOL_NAME = 'orbit_agent_delete'"))
    }

    func testTheToolCardDrawsThePreviewAndAnswersInItsWords() throws {
        let card = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ApprovalCards.swift")
        for wire in [
            "Approvals.deletePreview(toolName: approval.toolName ?? \"\", from: $0,",
            "} else if let deleting {",
            "title: words.heading(deleting)",
            "Text(deleting.name)",
            "Text(words.deleteStatus(approval.input, isRunner: deleting.isRunner,",
            // A runner lists the workspaces deleted with it, unless the server's impact sentence
            // (GitHub workspaces only detach) already says no workspace goes with it.
            "if deleting.isRunner && (deleting.workspaceImpact == nil || !deleting.workspaces.isEmpty) {\n                    deletedWithIt(deleting.workspaces)",
            "Text(words.note(deleting))",
            "Text(l10n.t(OrbitL10n.Sessions.approvalDeleteNoWorkspaces))",
            "CardCaption(l10n.t(OrbitL10n.Sessions.approvalDeleteGoesWith))",
            "if deleting != nil { return l10n.t(OrbitL10n.Sessions.approvalDeleteIt) }",
            "if let deleting { return deleting.declineName }",
        ] {
            XCTAssertTrue(card.contains(wire), "ApprovalCards.swift no longer has \(wire.debugDescription)")
        }
    }
}
