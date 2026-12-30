import XCTest
@testable import OrbitKit

final class SessionProjectCopyTests: XCTestCase {
    func testRowMenuOpensTheSession() {
        XCTAssertEqual(SessionProjectCopy.openSession, "Open Session")
        XCTAssertEqual(SessionProjectCopy.openCoordinator, "Open Coordinator")
    }

    func testProgressAndPageCountsUseTheDesignsWords() {
        XCTAssertEqual(SessionProjectCopy.progress(done: 0, total: 0), "0/0")
        XCTAssertEqual(SessionProjectCopy.progressHint(sessions: 5, running: 2), "5 sessions · 2 running")
        XCTAssertEqual(SessionProjectCopy.markHint(title: "Project one"), "Project one · open its sessions")
        XCTAssertEqual(SessionProjectCopy.markProgressHint(title: "Project one", done: 57, total: 85),
                       "Project one · 57/85 done · open its sessions")
        XCTAssertEqual(SessionProjectCopy.pageSubtitle(sessions: 5), "Project · 5 sessions")
        XCTAssertEqual(SessionProjectCopy.pageProgress(done: 3, total: 5, running: 2), "3/5 done · 2 running")
    }

    func testWaitingLinePreservesTheSessionWordsAndTitle() {
        XCTAssertEqual(SessionProjectCopy.waitingSession("Waiting for your confirmation", title: "Retry"),
                       "Waiting for your confirmation · Retry")
    }

    func testUnknownCoordinatorLeadAddsNoInventedPhrase() {
        XCTAssertNil(SessionProjectCopy.coordinatorLead(.unknown))
    }

    /// What a start request suggests, directly into the main branch the start card opens with — the
    /// sessions page passes `StartProject.mainBranch(suggested:standing:)` off the integration read it
    /// holds — or, with none at hand, the one the request names; main for a request that names none.
    /// Web: `sessionProjects.test.ts` › "says what a start request suggests directly into the main
    /// branch it names, main as before".
    func testTheSuggestionSaysDirectlyIntoTheMainBranchTheStartOpensWith() {
        let suggested = ProjectStartSettings(line: .main, upstreamRef: "refs/heads/master", automatic: true,
                                             maxConcurrentTasks: 2)
        XCTAssertEqual(SessionProjectCopy.startSuggestion(suggested), "Directly into master · 2 at a time")
        // The owner's own choice for this project outranks the suggestion, as on the start card.
        let chosen = ProjectIntegrationView(upstreamRef: "trunk", upstreamChosenAt: "2026-10-10T00:00:00Z",
                                            repository: "acme/payments")
        let main = StartProject.mainBranch(suggested: suggested.upstreamRef, standing: chosen)
        XCTAssertEqual(SessionProjectCopy.startSuggestion(suggested, main: main),
                       "Directly into trunk · 2 at a time")
        // Nothing lands for a folder that is not a git repository.
        XCTAssertEqual(SessionProjectCopy.startSuggestion(suggested, folderNotGit: true), "2 at a time")
        XCTAssertEqual(SessionProjectCopy.startSuggestion(ProjectStartSettings(line: .main, automatic: false,
                                                                               maxConcurrentTasks: 1)),
                       "Directly into main · 1 at a time")
        // A project branch names no main branch.
        XCTAssertEqual(SessionProjectCopy.startSuggestion(ProjectStartSettings(line: .projectBranch,
                                                                               upstreamRef: "refs/heads/master",
                                                                               automatic: true, maxConcurrentTasks: 3),
                                                          main: "master"),
                       "Project branch · 3 at a time")
    }

    /// The same cases as the web's `projectAbbreviation` tests and Android's ProjectAbbreviationTest.
    func testTheMarksAbbreviationIsTheWebsRule() {
        let cases: [(String, String)] = [
            ("Whiteboard fleet gate", "WFG"),
            ("Runner link v1", "RLV"),
            ("The list freshness project", "LFP"),
            ("Orbit files: drive, sync and share for the web", "OFDS"),
            ("launch", "L"),
            ("The", "T"),
            ("機隊作業目錄", "機隊"),
            ("白板選門：純測試腳本", "白板"),
            ("「白板」機組", "白板"),
            ("機", "機"),
            ("CDD14 NRSA 起步", "CN起"),
            ("  --- ", ""),
            ("", ""),
        ]
        for (title, abbreviation) in cases {
            XCTAssertEqual(SessionProjectAbbreviation.of(title), abbreviation, title)
        }
    }

    func testTheMarksHintCarriesTheProgressWhereItIsKnown() {
        let counts = ProjectSidebarTaskCounts(done: 57, failed: 0, total: 85)
        let listed = SessionProjectMark(projectId: "p", title: "Whiteboard fleet gate", status: .open,
                                        taskCounts: counts, runningCount: 3)
        XCTAssertEqual(listed.abbreviation, "WFG")
        XCTAssertEqual(listed.hint, "Whiteboard fleet gate · 57/85 done · open its sessions")
        let unlisted = SessionProjectMark(projectId: "p", title: "Whiteboard fleet gate", status: .done,
                                          taskCounts: nil, runningCount: 0)
        XCTAssertEqual(unlisted.hint, "Whiteboard fleet gate · open its sessions")
    }
}
