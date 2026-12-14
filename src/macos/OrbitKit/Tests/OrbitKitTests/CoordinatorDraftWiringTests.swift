import Foundation
import XCTest
@testable import OrbitKit

/// Start a new coordinator as a New Session draft (board coordinator-replace-model ⑦), wired the one way Linux can
/// see it: over the app's source, which only the macOS and iOS jobs compile. Each assertion turns red when its wire
/// is cut: the presses open the draft, the draft is framed and prefilled, and its Send replaces the coordinator with
/// what the draft shows and the owner's words instead of creating a session.
final class CoordinatorDraftWiringTests: XCTestCase {
    private struct Missing: Error, CustomStringConvertible {
        let what: String
        var description: String { "\(what) was not found: if it moved, move this check with it." }
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(what: relative)
    }

    private func section(_ source: String, from: String, to: String) throws -> String {
        guard let start = source.range(of: from),
              let end = source.range(of: to, range: start.upperBound..<source.endIndex) else {
            throw Missing(what: "\(from) … \(to)")
        }
        return String(source[start.lowerBound..<end.lowerBound])
    }

    private static let app = "src/macos/OrbitApp/Sources/OrbitApp/"

    func testTheDraftsSendReplacesTheCoordinatorWithThePickAndTheWords() throws {
        let console = try source(Self.app + "ConsoleModel.swift")
        let send = try section(console, from: "guard let agent = draftAgent else { return }",
                               to: "let attachmentIds = pendingAttachments.compactMap")
        XCTAssertTrue(send.contains("if let projectID = coordinatorForProjectID, !shell {"))
        XCTAssertTrue(send.contains("await replaceCoordinator(projectID, in: agent, firstMessage: materializedText)"))
        let replace = try section(console, from: "private func replaceCoordinator(_ projectID: String, in agent: Agent",
                                  to: "private func draftRequest(")
        XCTAssertTrue(replace.contains("projectID, workspaceID: agent.id,"))
        XCTAssertTrue(replace.contains("engine: engine, provider: provider,"))
        XCTAssertTrue(replace.contains("message: firstMessage)"))
        XCTAssertTrue(replace.contains("draftSessionCreated(session)"))
        XCTAssertFalse(replace.contains("createSession"))
    }

    func testTheDraftIsFramedAndOpensReadyToSend() throws {
        let view = try source(Self.app + "Views/AgentsView.swift")
        XCTAssertTrue(view.contains("if let intent = app.coordinatorDraftIntent { coordinatorIntentStrip(intent) }"))
        let adopt = try section(view, from: "private func adoptCoordinatorIntent()", to: "private func leaveCoordinatorIntent(")
        XCTAssertTrue(adopt.contains("draft.coordinatorForProjectID = intent.projectID"))
        XCTAssertTrue(adopt.contains("draft.composerText = CoordinatorDraftCopy.takeOverPrompt(project: intent.title)"))
        XCTAssertTrue(adopt.contains("ComposerPickedReference(kind: .project, id: intent.projectID)"))
    }

    func testThePressesOpenTheDraft() throws {
        let page = try source(Self.app + "Views/ProjectsView.swift")
        let start = try section(page, from: "private func startNewCoordinator(_ store: ProjectDetailModel, finished: Bool)",
                                to: "private func replaceCoordinator(")
        XCTAssertTrue(start.contains("model.startNewCoordinatorDraft(projectID: projectID,"))
        let strip = try section(try source(Self.app + "Views/Console/ConsoleView.swift"),
                                from: "onStartNewCoordinator: {", to: "guard !startingReplacementCoordinator")
        XCTAssertTrue(strip.contains("appModel.startNewCoordinatorDraft("))
    }
}
