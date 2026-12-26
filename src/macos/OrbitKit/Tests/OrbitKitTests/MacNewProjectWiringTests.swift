import Foundation
import XCTest
@testable import OrbitKit

/// The Mac's New project does what the web's does. The web sends no field of its own: it opens an ordinary new session
/// (`/workspaces/:id/new?intent=project`) and frames the draft with a title, a line and a dismissible strip. So the Mac
/// opens the same ordinary draft, flags it, and draws the same words.
///
/// SwiftUI doesn't exist on Linux, so nothing here compiles the views: each check reads the source it is about.
final class MacNewProjectWiringTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String {
            "\(path) wasn't found above this test. If it moved, point this check at its new home — "
                + "don't delete the check."
        }
    }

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

    private func app(_ relative: String) throws -> String {
        try source("src/macos/OrbitApp/Sources/OrbitApp/\(relative)")
    }

    private func slice(_ text: String, from start: String, to end: String) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`")
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    /// The web's words, read from the web, are the words the Mac's draft draws.
    func testTheMacFramesTheDraftInTheWebsWords() throws {
        let hero = try source("src/web/src/components/NewSessionProviderHero.tsx")
        let workspace = try source("src/web/src/components/WorkspaceView.tsx")
        let draft = try slice(try app("Views/AgentsView.swift"), from: "struct NewSessionView: View {",
                              to: "private var placePill: some View {")
        let words = [
            (hero, "Start a new project", "", "listNewProjectTitle"),
            (hero, "Describe what you want done — define the goal, acceptance criteria, and task breakdown together.", "", "listNewProjectDetail"),
            (workspace, "This will create a new project", "◧ ", "listNewProjectStrip"),
            (workspace, "Describe the outcome you want; Orbit will read the repository before working out the plan with you", "— ",
             "listNewProjectStripDetail"),
            (workspace, "Dismiss project intent", "", "listNewProjectDismiss"),
        ]
        for (web, phrase, lead, key) in words {
            XCTAssertTrue(web.contains(lead + "{t('sessions.\(key)')}"), "the web no longer says `\(phrase)`")
            XCTAssertEqual(OrbitL10n(.en).t("sessions.\(key)"), phrase)
            let drawn = (lead.isEmpty ? "" : "\"\(lead)\" + ") + "l10n.t(OrbitL10n.Sessions.\(key))"
            XCTAssertTrue(draft.contains(drawn), "the Mac draft doesn't say `\(phrase)`")
        }
    }

    /// New project opens the ordinary draft, as the web's route does, and flags it; nothing else sets the flag.
    func testNewProjectOpensTheOrdinaryDraftAndFlagsIt() throws {
        let web = try source("src/web/src/pages/ProjectsPage.tsx")
        XCTAssertTrue(web.contains("navigate(`/workspaces/${encodeId(first.id)}/new?intent=project`);"),
                      "the web's New project is a new session, framed")

        let page = try app("Views/MacProjectsPage.swift")
        XCTAssertTrue(page.contains("Button(action: newProject) {"))
        let press = try slice(page, from: "private func newProject() {", to: "\n    }\n")
        let open = try XCTUnwrap(press.range(of: "model.newSessionInCurrentAgent()"))
        let flag = try XCTUnwrap(press.range(of: "model.projectDraftIntent = model.composingAgentSession"))
        XCTAssertTrue(open.upperBound < flag.lowerBound, "flagged once the draft is open")
        XCTAssertFalse(press.contains("createSession"), "the session is the draft's own send, as any new session's")
    }

    /// One-shot: cleared on send, on dismiss and on leaving the draft; and the framing is the Mac's alone.
    func testTheIntentIsOneShotAndTheMacsAlone() throws {
        let draft = try slice(try app("Views/AgentsView.swift"), from: "struct NewSessionView: View {",
                              to: "private var placePill: some View {")
        XCTAssertTrue(draft.contains(".onChange(of: draft.draftPendingBubble != nil) { _, sent in\n"
                                     + "            if sent { app.projectDraftIntent = false }"), "cleared on send")
        XCTAssertTrue(draft.contains("Button { app.projectDraftIntent = false } label: { Text(\"✕\") }"),
                      "cleared on dismiss")
        XCTAssertTrue(draft.contains(".onDisappear {\n            if !app.composingAgentSession { app.projectDraftIntent = false }"),
                      "cleared on leaving the draft")
        for use in ["if app.projectDraftIntent { projectIntentTitle }", "if app.projectDraftIntent { projectIntentStrip }"] {
            let at = try XCTUnwrap(draft.range(of: use), "no `\(use)`")
            let before = draft[..<at.lowerBound]
            let directive = before.split(separator: "\n").last { $0.trimmingCharacters(in: .whitespaces).hasPrefix("#") }
            XCTAssertEqual(directive?.trimmingCharacters(in: .whitespaces), "#if os(macOS)", "`\(use)` is the Mac's")
        }
    }
}
