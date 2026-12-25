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

    private func source(_ path: String) throws -> String {
        try String(contentsOf: try repoRoot().appendingPathComponent(path), encoding: .utf8)
    }

    /// The catalog keys `text` says, as `pattern` finds them (`sessions.projectPause`).
    private func keys(_ text: String, _ pattern: String) throws -> Set<String> {
        Set(try NSRegularExpression(pattern: pattern).matches(in: text, range: NSRange(text.startIndex..., in: text)).compactMap { match in
            guard let ns = Range(match.range(at: 1), in: text), let key = Range(match.range(at: 2), in: text) else { return nil }
            return "\(text[ns].lowercased()).\(text[key])"
        })
    }
    private func webKeys(_ text: String) throws -> Set<String> { try keys(text, "'(sessions|common)\\.(\\w+)'") }
    private func swiftKeys() throws -> Set<String> {
        try keys(try source("src/macos/OrbitKit/Sources/OrbitKit/App/SessionProjectCopy.swift"),
                 "OrbitL10n\\.(Sessions|Common)\\.(\\w+)")
    }

    /// The web's words OrbitKit's table does not carry: the page's empty and failed states, which the app's
    /// page draws itself.
    private static let notInThisTable: Set<String> = ["sessions.listNoSessions", "sessions.projectUnread", "common.retry"]
    /// The one word OrbitKit says that the web's table does not: a start suggestion with no line chosen.
    private static let notOnTheWeb: Set<String> = ["sessions.projectSuggestWhenCommits"]

    /// Every word of the web's `sessionProjectCopy` is one `SessionProjectCopy` says off the same catalog
    /// key, or is named above: a sentence the web adds that OrbitKit does not carry fails.
    func testEveryWebWordIsHeldHereOrNamed() throws {
        let web = try source(Self.webSource)
        let open = try XCTUnwrap(web.range(of: "export const sessionProjectCopy = "), "no sessionProjectCopy")
        let close = try XCTUnwrap(web.range(of: "\n});", range: open.upperBound..<web.endIndex))
        let table = try webKeys(String(web[open.upperBound..<close.lowerBound]))
        XCTAssertGreaterThan(table.count, 40, "no words read from sessionProjectCopy")
        XCTAssertEqual(table.subtracting(try swiftKeys()), Self.notInThisTable)
    }

    /// And nothing OrbitKit says — the landing line's words and the coordinator's leads with the table — is
    /// missing from the web's file.
    func testEveryWordHereIsTheWebs() throws {
        XCTAssertEqual(try swiftKeys().subtracting(try webKeys(try source(Self.webSource))), Self.notOnTheWeb)
    }

    func testTheEnglishStays() {
        typealias Copy = SessionProjectCopy
        XCTAssertEqual([Copy.noCoordinator, Copy.coordinatorFailed, Copy.coordinatorRetrying, Copy.pausedCoordinatorEnded],
                       ["No coordinator", "Coordinator failed", "Coordinator retrying", "Coordinator ended"])
        XCTAssertEqual([Copy.openSession, Copy.complete, Copy.openCoordinator, Copy.sessions, Copy.openProject, Copy.pin, Copy.unpin, Copy.move],
                       ["Open Session", "Complete", "Open Coordinator", "Sessions", "Open Project", "Pin", "Unpin", "Move…"])
        XCTAssertEqual(Copy.progress(done: 23, total: 47), "23/47")
        XCTAssertEqual(Copy.progressHint(sessions: 23, running: 47), "23 sessions · 47 running")
        XCTAssertEqual(Copy.markHint(title: "Launch"), "Launch · open its sessions")
        XCTAssertEqual(Copy.markProgressHint(title: "Launch", done: 23, total: 47), "Launch · 23/47 done · open its sessions")
        XCTAssertEqual(Copy.waitingSession("Decision for you", title: "Build"), "Decision for you · Build")
        XCTAssertEqual(Copy.pageSubtitle(sessions: 23), "Project · 23 sessions")
        XCTAssertEqual(Copy.pageProgress(done: 23, total: 47, running: 61), "23/47 done · 61 running")
        XCTAssertEqual(Copy.pageNotStarted(tasks: 1), "Not started · 1 task")
        XCTAssertEqual(Copy.pageNotStarted(tasks: 5), "Not started · 5 tasks")
        XCTAssertEqual(Copy.startAsked("2h ago"), "asked 2h ago")
        XCTAssertEqual(Copy.startSuggestion(ProjectStartSettings(line: .projectBranch, automatic: true, maxConcurrentTasks: 2)),
                       "Project branch · 2 at a time")
        XCTAssertEqual(Copy.startSuggestion(ProjectStartSettings(line: .main, automatic: false, maxConcurrentTasks: 1)),
                       "Directly into main · 1 at a time")
        XCTAssertEqual(Copy.landingSilentWord(minutes: nil), "no report yet")
        XCTAssertEqual(Copy.landingSilentWord(minutes: 11), "no report for 11m")
        XCTAssertEqual([Copy.landingTimedOut, Copy.landingNoWordFromRunner, Copy.landingBlockedByConflict],
                       ["timed out", "no word from runner", "blocked by merge conflict"])
    }

    func testTheWordsFollowTheLanguage() throws {
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(SessionProjectCopy.Words(zh).noCoordinator, "\u{6CA1}\u{6709}\u{534F}\u{8C03}\u{8005}")
        XCTAssertNotEqual(SessionProjectCopy.Words(zh).landingBlockedByConflict, SessionProjectCopy.landingBlockedByConflict)
        XCTAssertNotEqual(SessionProjectCopy.pageNotStarted(tasks: 5, l10n: zh), SessionProjectCopy.pageNotStarted(tasks: 5))
        XCTAssertTrue(SessionProjectCopy.pageNotStarted(tasks: 5, l10n: zh).contains("5"))
        let web = try source(Self.webSource)
        XCTAssertTrue(web.contains("export const SESSION_PROJECT_TIMED_OUT = englishT('sessions.projectTimedOut');"))
        XCTAssertTrue(web.contains("export const SESSION_PROJECT_NO_WORD = englishT('sessions.projectNoWord');"))
        XCTAssertTrue(web.contains("export const SESSION_PROJECT_BLOCKED = englishT('sessions.projectBlockedByConflict');"))
    }

    /// Each kind of coordinator item says the same key on both ends.
    func testEveryCoordinatorLeadPhraseIsTheWebsOwn() throws {
        let web = try source(Self.webSource)
        let swift = try source("src/macos/OrbitKit/Sources/OrbitKit/App/SessionProjectCopy.swift")
        let kinds: [(CoordinatorLeadKind, String)] = [
            (.integrationConflict, "projectLeadConflict"), (.integrationCheckFailed, "projectLeadChecksFailed"),
            (.integrationError, "projectLeadIntegrationError"), (.taskFailed, "projectLeadTaskFailed"),
            (.deliveryReview, "projectLeadDeliveryReview"),
            // §10.7: work not seen on its line, in the words R29-10 settled.
            (.landingUnobserved, "projectLeadUnobserved"),
        ]
        for (kind, key) in kinds {
            XCTAssertTrue(web.contains("\(kind.rawValue): 'sessions.\(key)',"), "the web says another word for \(kind.rawValue)")
            XCTAssertTrue(swift.contains("return l10n.t(OrbitL10n.Sessions.\(key))"), "OrbitKit does not say \(key)")
            XCTAssertNotNil(SessionProjectCopy.coordinatorLead(kind))
        }
    }
}
