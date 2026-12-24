import Foundation
import XCTest
@testable import OrbitKit

/// A missing web counterpart fails: the project words must be checked on both clients.
final class SessionProjectCopyParityTests: XCTestCase {
    private static let webSource = "src/web/src/lib/sessionProjects.ts"

    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.webSource).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        throw ParityError.noRepo
    }

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        var description: String {
            "\(SessionProjectCopyParityTests.webSource) was not found above this test file. "
                + "OrbitKit's SessionProjectCopy is one half of a pair; if the web half moved, "
                + "move this check with it rather than deleting it."
        }
    }

    private func web() throws -> String {
        let source = try String(contentsOf: try repoRoot().appendingPathComponent(Self.webSource),
                                encoding: .utf8)
        return source
            .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "([=:])\\s*\\n\\s*(['`])", with: "$1 $2",
                                  options: .regularExpression)
    }

    func testRowAndPageConstantsAreTheWebsOwn() throws {
        let web = try web()
        let constants: [(String, String)] = [
            ("noCoordinator", SessionProjectCopy.noCoordinator),
            ("coordinatorFailed", SessionProjectCopy.coordinatorFailed),
            ("coordinatorRetrying", SessionProjectCopy.coordinatorRetrying),
            ("pausedCoordinatorEnded", SessionProjectCopy.pausedCoordinatorEnded),
            ("openSession", SessionProjectCopy.openSession),
            ("complete", SessionProjectCopy.complete),
            ("openCoordinator", SessionProjectCopy.openCoordinator),
            ("sessions", SessionProjectCopy.sessions),
            ("openProject", SessionProjectCopy.openProject),
            ("pin", SessionProjectCopy.pin),
            ("unpin", SessionProjectCopy.unpin),
            ("move", SessionProjectCopy.move),
            ("coordinatorSection", SessionProjectCopy.coordinatorSection),
            ("pageSubtitleLoading", SessionProjectCopy.pageSubtitleLoading),
            ("startReview", SessionProjectCopy.startReview),
            ("startNotAsked", SessionProjectCopy.startNotAsked),
            ("startHint", SessionProjectCopy.startHint),
        ]
        for (key, copy) in constants {
            XCTAssertTrue(web.contains("\(key): '\(copy)',"),
                          "\(key): the web's words drifted from \(copy.debugDescription)")
        }
    }

    func testRowAndPageTemplatesAreTheWebsOwn() throws {
        let web = try web()
        let templates: [(String, String)] = [
            ("progress: (done: number, total: number)",
             SessionProjectCopy.progress(done: 23, total: 47)
                .replacingOccurrences(of: "23", with: "${done}")
                .replacingOccurrences(of: "47", with: "${total}")),
            ("progressHint: (sessions: number, running: number)",
             SessionProjectCopy.progressHint(sessions: 23, running: 47)
                .replacingOccurrences(of: "23", with: "${sessions}")
                .replacingOccurrences(of: "47", with: "${running}")),
            // The mark on a member's own row (owner 2026-11-07): the web's hover, iOS's accessibility label.
            ("markHint: (title: string)",
             SessionProjectCopy.markHint(title: "PROJECT_TITLE")
                .replacingOccurrences(of: "PROJECT_TITLE", with: "${title}")),
            ("markProgressHint: (title: string, done: number, total: number)",
             SessionProjectCopy.markProgressHint(title: "PROJECT_TITLE", done: 23, total: 47)
                .replacingOccurrences(of: "PROJECT_TITLE", with: "${title}")
                .replacingOccurrences(of: "23", with: "${done}")
                .replacingOccurrences(of: "47", with: "${total}")),
            ("waitingSession: (text: string, title: string)",
             SessionProjectCopy.waitingSession("WAIT_TEXT", title: "SESSION_TITLE")
                .replacingOccurrences(of: "WAIT_TEXT", with: "${text}")
                .replacingOccurrences(of: "SESSION_TITLE", with: "${title}")),
            ("pageSubtitle: (sessions: number)",
             SessionProjectCopy.pageSubtitle(sessions: 23)
                .replacingOccurrences(of: "23", with: "${sessions}")),
            ("pageProgress: (done: number, total: number, running: number)",
             SessionProjectCopy.pageProgress(done: 23, total: 47, running: 61)
                .replacingOccurrences(of: "23", with: "${done}")
                .replacingOccurrences(of: "47", with: "${total}")
                .replacingOccurrences(of: "61", with: "${running}")),
            ("startAsked: (ago: string)",
             SessionProjectCopy.startAsked("AGO").replacingOccurrences(of: "AGO", with: "${ago}")),
        ]
        for (signature, copy) in templates {
            XCTAssertTrue(web.contains("\(signature) => `\(copy)`,"),
                          "\(signature): the web's template drifted from \(copy.debugDescription)")
        }
    }

    /// The words the tests in this file hold to the web's.
    private static let held: Set<String> = [
        "noCoordinator", "openSession", "complete", "openCoordinator", "sessions", "openProject", "pin", "unpin", "move",
        "coordinatorSection", "pageSubtitleLoading", "startReview", "startNotAsked", "startHint",
        "progress", "progressHint", "markHint", "markProgressHint", "waitingSession", "pageSubtitle", "pageProgress", "startAsked",
        "pageNotStarted", "startSuggestion",
        "pause", "resume", "pausedAtLimit", "pausedRuns", "pausedAgo", "pausedTitle", "pausedStill", "undo",
        "resumedTitle", "resumedLimitNote", "refusedTitle", "refusedReason",
        "coordinatorFailed", "coordinatorRetrying", "pausedCoordinatorEnded",
    ]
    /// The web's words OrbitKit's table does not carry: the project page's status line before any count,
    /// its empty and failed states, and the title of a listed project the list knows no title for (the app
    /// falls back to "Project" itself, as the web's word says).
    private static let notInThisTable: Set<String> = ["pageStatus", "pageEmpty", "pageUnread", "retry", "untitled"]

    /// Every word of the web's `SESSION_PROJECT_COPY` is held here or named above as not in this table:
    /// a sentence the web adds that OrbitKit does not carry fails.
    func testEveryWebWordIsHeldHereOrNamed() throws {
        let web = try web()
        let open = try XCTUnwrap(web.range(of: "export const SESSION_PROJECT_COPY = {"), "no SESSION_PROJECT_COPY")
        let close = try XCTUnwrap(web.range(of: "\n} as const;", range: open.upperBound..<web.endIndex))
        let table = String(web[open.upperBound..<close.lowerBound])
        let keys = try NSRegularExpression(pattern: "^  (\\w+):", options: [.anchorsMatchLines])
            .matches(in: table, range: NSRange(table.startIndex..., in: table))
            .compactMap { Range($0.range(at: 1), in: table).map { String(table[$0]) } }
        XCTAssertFalse(keys.isEmpty, "no words read from SESSION_PROJECT_COPY")
        for key in keys where !Self.held.contains(key) && !Self.notInThisTable.contains(key) {
            XCTFail("SESSION_PROJECT_COPY says \(key), which SessionProjectCopy neither holds nor names")
        }
        for key in Self.held.union(Self.notInThisTable).subtracting(keys).sorted() {
            XCTFail("SESSION_PROJECT_COPY no longer says \(key)")
        }
    }

    /// The start row's two sentences that branch, held to the web's spelling of each branch.
    func testTheNotStartedLineAndTheSuggestionAreTheWebsOwn() throws {
        let web = try web()
        XCTAssertTrue(web.contains("pageNotStarted: (tasks: number) => `Not started · ${tasks} ${tasks === 1 ? 'task' : 'tasks'}`,"))
        XCTAssertEqual(SessionProjectCopy.pageNotStarted(tasks: 1), "Not started · 1 task")
        XCTAssertEqual(SessionProjectCopy.pageNotStarted(tasks: 5), "Not started · 5 tasks")
        // Directly into the main branch the start names (`runLineMain`, `Directly into ${main}`): main, on a
        // project on main.
        XCTAssertTrue(web.contains("`${settings.line === 'MAIN' ? runLineMain(main) : 'Project branch'} · ${settings.maxConcurrentTasks} at a time`,"))
        XCTAssertTrue(web.contains("main: string = mainBranchName(settings.upstreamRef),"))
        let words = try String(contentsOf: try repoRoot().appendingPathComponent("src/web/src/lib/projectStart.ts"),
                               encoding: .utf8)
        XCTAssertTrue(words.contains("return `Directly into ${main}`;"),
                      "the web no longer says Directly into the project's main branch")
        XCTAssertEqual(SessionProjectCopy.startSuggestion(
            ProjectStartSettings(line: .projectBranch, automatic: true, maxConcurrentTasks: 2)),
            "Project branch · 2 at a time")
        XCTAssertEqual(SessionProjectCopy.startSuggestion(
            ProjectStartSettings(line: .main, automatic: false, maxConcurrentTasks: 1)),
            "Directly into main · 1 at a time")
    }

    /// The compact landing line's own scale for a runner that has gone quiet — one step shorter than
    /// the project page's `No report`, and the same fact.
    func testTheSilentWordIsTheWebsOwn() throws {
        let web = try web()
        XCTAssertTrue(web.contains("return minutes === null ? 'no report yet' : `no report for ${minutes}m`;"),
                      "the compact no-report words drifted")
        XCTAssertEqual(SessionProjectCopy.landingSilentWord(minutes: nil), "no report yet")
        XCTAssertEqual(SessionProjectCopy.landingSilentWord(minutes: 11), "no report for 11m")
    }

    /// §7.2 V6's two words on this row: the server's timeout and its SILENT claim, held to the
    /// web's own constants.
    func testTheLivenessWordsAreTheWebsOwn() throws {
        let web = try web()
        XCTAssertTrue(web.contains("export const SESSION_PROJECT_TIMED_OUT = '\(SessionProjectCopy.landingTimedOut)';"),
                      "the row's timeout word drifted")
        XCTAssertTrue(web.contains("export const SESSION_PROJECT_NO_WORD = '\(SessionProjectCopy.landingNoWordFromRunner)';"),
                      "the row's silent word drifted")
        XCTAssertTrue(web.contains("export const SESSION_PROJECT_BLOCKED = '\(SessionProjectCopy.landingBlockedByConflict)';"),
                      "the row's blocked word drifted")
    }

    func testEveryCoordinatorLeadPhraseIsTheWebsOwn() throws {
        let web = try web()
        let kinds: [CoordinatorLeadKind] = [
            .integrationConflict, .integrationCheckFailed, .integrationError, .taskFailed, .deliveryReview,
            // §10.7: work not seen on its line, in the words R29-10 settled.
            .landingUnobserved,
        ]
        for kind in kinds {
            let copy = try XCTUnwrap(SessionProjectCopy.coordinatorLead(kind))
            XCTAssertTrue(web.contains("\(kind.rawValue): '\(copy)',"),
                          "the coordinator phrase for \(kind.rawValue) drifted from \(copy.debugDescription)")
        }
    }
}
