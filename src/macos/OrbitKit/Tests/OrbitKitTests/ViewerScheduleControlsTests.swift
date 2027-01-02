import XCTest

/// Pausing and resuming a schedule need a MEMBER of the team (apiserver auth/team-role-cases.ts): every place the Mac and
/// iPhone apps draw either asks the reader's role in the account.
final class ViewerScheduleControlsTests: XCTestCase {
    private func source(_ file: String) throws -> String {
        var root = URL(fileURLWithPath: #filePath)
        for _ in 0..<4 { root.deleteLastPathComponent() }
        return try String(contentsOf: root.appendingPathComponent("OrbitApp/Sources/OrbitApp/Views/\(file)"), encoding: .utf8)
    }
    private func count(_ text: String, in source: String) -> Int { source.components(separatedBy: text).count - 1 }

    func testTheRowsSwipeAndMenuLeaveTheToggleOutForAViewer() throws {
        let row = try source("ScheduleRowActions.swift")
        XCTAssertTrue(row.contains("let mayWork = model.accounts.mayWork\n"))
        XCTAssertTrue(row.contains("let toggle: RowSwipeAction? = !mayWork ? nil\n"))
        XCTAssertTrue(row.contains("let runNow: RowSwipeAction? = held || !mayWork ? nil\n"))
        XCTAssertTrue(row.contains("leading = [toggle, runNow].compactMap { $0 }"))
        XCTAssertTrue(row.contains("menu = [[runNow, toggle, rename, change, openLastRun].compactMap { $0 }, [delete].compactMap { $0 }]"))
        XCTAssertTrue(row.contains("leadingFullSwipe = mayWork\n"), "a full swipe must not reach Run now in the toggle's place")
        XCTAssertEqual(count("scheduled.pause(", in: row), 1)
        XCTAssertEqual(count("scheduled.resume(", in: row), 1)
    }

    func testTheSchedulesDoorsLeaveItOutForAViewer() throws {
        let page = try source("ScheduledPage.swift")
        XCTAssertTrue(page.contains("if model.accounts.mayWork {\n                        doorButton(l10n.t(SC.Actions.runNow), prominent: true)"))
        XCTAssertTrue(page.contains("if model.accounts.mayWork {\n                        if s.state == \"PAUSED\" || s.state == \"HELD\" {\n                            doorButton(l10n.t(SC.Actions.resume))"),
                      "the schedule's page")
        XCTAssertEqual(count("scheduled.pause(", in: page), 1)
        XCTAssertEqual(count("scheduled.resume(", in: page), 1)

        let column = try source("ScheduledMacColumn.swift")
        XCTAssertTrue(column.contains("if model.accounts.mayWork {\n                    if s.state == \"PAUSED\" || s.state == \"HELD\" {\n                        door(l10n.t(SC.Actions.resume))"),
                      "the Mac's not-started card")
        XCTAssertEqual(count("scheduled?.pause(", in: column), 1)
        XCTAssertEqual(count("scheduled?.resume(", in: column), 1)
    }

    func testTheWaitingCardsLeaveItOutForAViewer() throws {
        let cards = try source("ScheduleCards.swift")
        XCTAssertTrue(cards.contains("if appModel.accounts.mayWork {\n                        door(l10n.t(A.runNow), primary: true)"), "a run that did not start")
        XCTAssertTrue(cards.contains("if appModel.accounts.mayWork {\n                    secondary(l10n.t(SC.Actions.pauseSchedule))"), "a failure's card")
        XCTAssertTrue(cards.contains("if appModel.accounts.mayWork {\n                    secondary(l10n.t(SC.Actions.resume))"), "a held schedule's card")
        XCTAssertEqual(count("scheduled?.pause(", in: cards), 1)
        XCTAssertEqual(count("scheduled?.resume(", in: cards), 1)

        let condition = try source("ConditionViews.swift")
        XCTAssertTrue(condition.contains("ConditionDisplay.waitingActions(item, scheduleId: condition?.scheduleId, mayWork: appModel.accounts.mayWork, l10n: l10n)"))
        XCTAssertEqual(count("ConditionDisplay.waitingActions(", in: condition), 1)
        XCTAssertEqual(count("scheduled?.pause(", in: condition), 1)
    }
}
