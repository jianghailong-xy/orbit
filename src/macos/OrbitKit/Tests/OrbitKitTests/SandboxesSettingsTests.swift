import Foundation
#if canImport(FoundationNetworking)
import FoundationNetworking
#endif
import XCTest
@testable import OrbitKit

private final class AccountSandboxesProtocol: URLProtocol, @unchecked Sendable {
    static var handler: (@Sendable (URLRequest) -> (status: Int, data: Data))?
    override class func canInit(with request: URLRequest) -> Bool { true }
    override class func canonicalRequest(for request: URLRequest) -> URLRequest { request }
    override func startLoading() {
        let answer = Self.handler?(request) ?? (status: 500, data: Data())
        let response = HTTPURLResponse(url: request.url!, statusCode: answer.status, httpVersion: nil, headerFields: nil)!
        client?.urlProtocol(self, didReceive: response, cacheStoragePolicy: .notAllowed)
        client?.urlProtocol(self, didLoad: answer.data)
        client?.urlProtocolDidFinishLoading(self)
    }
    override func stopLoading() {}
}

/// Settings → Sandboxes on iOS (docs/sandbox-design.md §9; docs/mocks/ios-settings-sandboxes):
/// decoding real apiserver captures, pure formatting/chart parity with web `sandboxRows.ts` &
/// `SandboxesPage.tsx`, APIClient routes, copy parity, and iOS SettingsSheet / SandboxesSettingsView wiring.
final class SandboxesSettingsTests: XCTestCase {

    override func tearDown() {
        AccountSandboxesProtocol.handler = nil
        super.tearDown()
    }

    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent("src/web/src/test/sandboxSettingsPayloads.json").path) {
                return dir
            }
            dir.deleteLastPathComponent()
        }
        throw CocoaError(.fileNoSuchFile)
    }

    private func read(_ relative: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relative)
        return try String(contentsOf: url, encoding: .utf8)
            .replacingOccurrences(of: "'\\s*\\+\\s*'", with: "", options: .regularExpression)
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
    }

    private func raw(_ relative: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relative)
        return try String(contentsOf: url, encoding: .utf8)
    }

    private struct Capture: Decodable {
        let me: User
        let sandboxes: [AccountSandbox]
        let history: [String: [SandboxEvent]]
        let usageOff: SandboxUsage
        let emptyUsage: SandboxUsage
        let turnedOn: User
    }

    private func capture() throws -> Capture {
        let data = try Data(contentsOf: try repoRoot().appendingPathComponent("src/web/src/test/sandboxSettingsPayloads.json"))
        return try JSONDecoder().decode(Capture.self, from: data)
    }

    private func client() -> APIClient {
        let config = URLSessionConfiguration.ephemeral
        config.protocolClasses = [AccountSandboxesProtocol.self]
        return APIClient(baseURL: URL(string: "https://orbit.test")!, tokenStore: InMemoryTokenStore(),
                         session: URLSession(configuration: config))
    }

    // MARK: - Payloads & formatting

    func testDecodesRealServerCaptureAndOrdersRowsLikeWeb() throws {
        let cap = try capture()
        XCTAssertEqual(cap.me.sandboxesAvailable, true)
        XCTAssertTrue(cap.me.preferences?.sandboxesOn ?? true)
        XCTAssertEqual(cap.turnedOn.preferences?.sandboxesEnabled, true)
        XCTAssertEqual(cap.sandboxes.count, 6)

        // History order: running and pending, then every ended one (newest first within each).
        let ordered = AccountSandboxes.orderedHistory(cap.sandboxes)
        XCTAssertEqual(ordered.map(\.state), ["RUNNING", "RUNNING", "CANCELLED", "FAILED", "STOPPED", "PURGED"])
        XCTAssertEqual(AccountSandboxes.groupRank("CANCELLED"), AccountSandboxes.groupRank("STOPPED"))
        XCTAssertEqual(AccountSandboxes.groupRank("CANCELLED"), AccountSandboxes.groupRank("FAILED"))
        XCTAssertEqual(AccountSandboxes.groupRank("CANCELLED"), AccountSandboxes.groupRank("PURGED"))
        XCTAssertEqual(AccountSandboxes.dotKind("CANCELLED"), .stopped)
        XCTAssertTrue(AccountSandboxes.settledStates.contains("CANCELLED"))

        // Running & pending rows sorted by metered first then largest core-hours share.
        let current = try XCTUnwrap(cap.usageOff.months.first)
        let active = AccountSandboxes.activeRows(cap.sandboxes, currentMonth: current)
        let canary = try XCTUnwrap(cap.sandboxes.first { $0.purpose?.contains("canary") == true })
        let webBuilder = try XCTUnwrap(cap.sandboxes.first { $0.purpose?.contains("web client") == true })
        XCTAssertEqual(active.count, 2)
        XCTAssertEqual(active[0].row.id, canary.id)
        XCTAssertGreaterThan(active[0].coreHours, active[1].coreHours)
        XCTAssertEqual(active[1].row.id, webBuilder.id)
        // A queued one adds nothing while it waits: no share, even when it ran earlier this month.
        let waiting = AccountSandbox(id: canary.id, state: "QUEUED", imageRef: canary.imageRef, createdAt: canary.createdAt)
        XCTAssertEqual(AccountSandboxes.activeRows([waiting], currentMonth: current).first?.coreHours, 0)

        // StoppedByTurningOff counts only active/pending sandboxes.
        XCTAssertEqual(AccountSandboxes.stoppedByTurningOff(cap.sandboxes).count, 2)
        let cancelledRow = try XCTUnwrap(cap.sandboxes.first { $0.state == "CANCELLED" })
        XCTAssertTrue(AccountSandboxes.stoppedByTurningOff([cancelledRow]).isEmpty)

        // Empty usage decodes cleanly.
        XCTAssertEqual(cap.emptyUsage.months.first?.coreHours, 0)
        XCTAssertTrue(cap.emptyUsage.days?.isEmpty == true)
    }

    func testFormattingMatchesSandboxRowsTS() throws {
        let cap = try capture()
        let running = try XCTUnwrap(cap.sandboxes.first { $0.purpose?.contains("canary") == true })
        let cancelled = try XCTUnwrap(cap.sandboxes.first { $0.state == "CANCELLED" })
        let failed = try XCTUnwrap(cap.sandboxes.first { $0.state == "FAILED" })
        let stopped = try XCTUnwrap(cap.sandboxes.first { $0.state == "STOPPED" })
        let purged = try XCTUnwrap(cap.sandboxes.first { $0.state == "PURGED" })

        XCTAssertEqual(AccountSandboxes.billName(running), "Run the apiserver pg specs for the canary fix")
        XCTAssertEqual(AccountSandboxes.machineLabel(running), "Linux · orbit-sandbox")
        XCTAssertEqual(AccountSandboxes.accountDiskLine(running), "1.2 GB of 20 GB")
        XCTAssertEqual(AccountSandboxes.stateLine(cancelled), "Cancelled: stopped by an agent")
        XCTAssertEqual(AccountSandboxes.accountDiskLine(cancelled), "10 GB disk")
        XCTAssertEqual(AccountSandboxes.failureLine(failed), "Failed: the unpack Pod ended (exit 1, Error). The sandbox's disk is 10 GiB")
        XCTAssertEqual(AccountSandboxes.stateLine(stopped), "Stopped: its time ran out")
        let planStopped = AccountSandbox(id: "pl", state: "STOPPED", imageRef: stopped.imageRef, createdAt: stopped.createdAt, stopReason: "PLAN_LIMIT")
        let unstartedStopped = AccountSandbox(id: "pns", kind: "WINDOWS", state: "PURGED", imageRef: stopped.imageRef, createdAt: stopped.createdAt, stopReason: "PLAN_NOT_STARTED")
        let androidPlanStopped = AccountSandbox(id: "apa", kind: "ANDROID", state: "PURGED", imageRef: stopped.imageRef, createdAt: stopped.createdAt, stopReason: "PLAN_LIMIT")
        let unknownStopped = AccountSandbox(id: "unk", state: "STOPPED", imageRef: stopped.imageRef, createdAt: stopped.createdAt, stopReason: "SOMETHING_NEW")
        XCTAssertEqual(AccountSandboxes.stateLine(planStopped), "Stopped: no core-hours left")
        XCTAssertEqual(AccountSandboxes.stateLine(unstartedStopped), "Stopped: the plan has not started · Files deleted")
        XCTAssertEqual(AccountSandboxes.stateLine(androidPlanStopped), "Stopped: no core-hours left · Device discarded")
        XCTAssertEqual(AccountSandboxes.stateLine(unknownStopped), "Stopped: SOMETHING_NEW")
        XCTAssertEqual(AccountSandboxes.historyLine(SandboxEvent(id: "e-pl", kind: "STOPPED", at: "2026-12-04T00:00:00Z", stopReason: "PLAN_LIMIT")),
                       "Stopped: no core-hours left")
        XCTAssertEqual(AccountSandboxes.historyLine(SandboxEvent(id: "e-pns", kind: "STOPPED", at: "2026-12-04T00:00:00Z", stopReason: "PLAN_NOT_STARTED")),
                       "Stopped: the plan has not started")
        XCTAssertEqual(AccountSandboxes.accountDiskLine(purged), "10 GB disk")
        XCTAssertEqual(AccountSandboxes.deletedLine(purged, timeZone: TimeZone(secondsFromGMT: 0)!),
                       "Deleted on Nov 14, 2026: 30 days after its last stop")

        // Core-hours & running-now copy
        XCTAssertEqual(AccountSandboxes.coreHoursLine(0), "0 core-hours")
        XCTAssertEqual(AccountSandboxes.coreHoursLine(1), "1 core-hour")
        XCTAssertEqual(AccountSandboxes.coreHoursLine(1.668), "1.67 core-hours")
        XCTAssertEqual(AccountSandboxes.coreHoursNumber(32.51), "32.51")
        XCTAssertEqual(AccountSandboxes.runningNowLine(count: 0, cores: 0), "Nothing running now")
        XCTAssertEqual(AccountSandboxes.runningNowLine(count: 2, cores: 4), "2 running now · 4 cores · adds 4 core-hours an hour")
        XCTAssertEqual(AccountSandboxes.runningNowLine(count: 1, cores: 1, queued: 2),
                       "1 running now · 1 core · adds 1 core-hour an hour · 2 waiting for room")

        // Confirmation prompts
        XCTAssertEqual(AccountSandboxes.turnOffQuestion(running: 0).description,
                       "No sandbox is running. Agents cannot create or wake a sandbox until you turn this on again.")
        XCTAssertEqual(AccountSandboxes.turnOffQuestion(running: 1).description,
                       "1 running sandbox will stop. It keeps its disk for 30 days. Agents cannot create or wake a sandbox until you turn this on again.")
        XCTAssertEqual(AccountSandboxes.turnOffQuestion(running: 2).description,
                       "2 running sandboxes will stop. Each keeps its disk for 30 days. Agents cannot create or wake a sandbox until you turn this on again.")
        let delQ = AccountSandboxes.deleteQuestion(running)
        XCTAssertEqual(delQ.title, "Delete this sandbox (orbit-sandbox)?")
        XCTAssertEqual(delQ.description, "This deletes its disk (1.2 GB of 20 GB used) and everything on it now, not after 30 days. It cannot be undone.")

        // History event lines
        let events = try XCTUnwrap(cap.history[purged.id])
        XCTAssertEqual(events.prefix(3).map(AccountSandboxes.historyLine), ["Created", "Stopped: stopped by an agent", "Woken"])
        XCTAssertEqual(AccountSandboxes.historyLine(SandboxEvent(id: "q1", kind: "QUEUED", at: "2026-12-04T00:00:00Z")), "Queued for room")
        XCTAssertEqual(AccountSandboxes.historyLine(SandboxEvent(id: "q2", kind: "QUEUE_ENDED", at: "2026-12-04T00:00:00Z", queueOutcome: "STARTED", waitedMs: 725_000)),
                       "Started after 12 min 5 s in the queue")
        XCTAssertEqual(AccountSandboxes.historyLine(SandboxEvent(id: "q2h", kind: "QUEUE_ENDED", at: "2026-12-04T00:00:00Z", queueOutcome: "STARTED", waitedMs: 7_800_000)),
                       "Started after 2 h 10 min in the queue")
        XCTAssertEqual(AccountSandboxes.historyLine(SandboxEvent(id: "q3", kind: "QUEUE_ENDED", at: "2026-12-04T00:00:00Z", queueOutcome: "CANCELLED")),
                       "Left the queue: stopped")
    }

    /// The History row's strip (web `runWhen`, `historyResources`) and the running line's start (web `timeLine`), in UTC.
    func testHistoryStripMatchesSandboxRowsTS() throws {
        let utc = TimeZone(secondsFromGMT: 0)!
        let now = try XCTUnwrap(RelativeTime.parse("2026-12-17T15:00:00Z"))
        func row(_ state: String, start: String? = nil, stop: String? = nil, stopsAt: String? = nil,
                 requested: String? = "2026-12-17T14:03:00Z", kind: String? = nil, used: String? = nil) -> AccountSandbox {
            AccountSandbox(id: "s", kind: kind, state: state, imageRef: "orbit-sandbox", cpuMillis: 4000, memoryMiB: 16384, diskGiB: 40,
                           createdAt: "2026-12-17T11:30:00Z", stopsAt: stopsAt, diskUsedBytes: used,
                           runStartedAt: start, stoppedAt: stop, requestedAt: requested)
        }
        func when(_ r: AccountSandbox) -> String? {
            AccountSandboxes.runWhen(r, now: now, timeZone: utc).map { "\($0.label) \($0.value)" }
        }
        XCTAssertEqual(when(row("RUNNING", start: "2026-12-17T12:40:00Z")), "Started 12:40")
        XCTAssertEqual(when(row("STARTING")), "Since 14:03")
        XCTAssertEqual(when(row("STOPPED", start: "2026-12-17T09:12:00Z", stop: "2026-12-17T09:59:00Z")), "Started 09:12")
        XCTAssertEqual(when(row("STOPPED", start: "2026-12-16T22:40:00Z", stop: "2026-12-17T01:10:00Z")), "Started Dec 16, 22:40")
        XCTAssertEqual(when(row("PURGED", start: "2025-10-15T10:02:00Z", stop: "2025-10-15T10:44:00Z")), "Started Oct 15, 2025, 10:02")
        XCTAssertEqual(when(row("FAILED")), "Made 11:30")
        XCTAssertNil(when(row("QUEUED")))
        XCTAssertNil(when(row("FAILED", requested: nil)), "an older apiserver sends no times")

        let measured = AccountSandboxes.historyResources(row("STOPPED", used: String(6 * 1_073_741_824)))
        XCTAssertEqual([measured.cpu, measured.memory, measured.disk?.detail], ["4 cores", "16 GB", "6 / 40 GB"])
        XCTAssertEqual(measured.disk?.percent, 15)
        XCTAssertEqual(AccountSandboxes.historyResources(row("PURGED", used: "1073741824")).disk?.detail, "40 GB")
        XCTAssertNil(AccountSandboxes.historyResources(row("PURGED", used: "1073741824")).disk?.percent)
        XCTAssertNil(AccountSandboxes.historyResources(row("STOPPED", kind: "WINDOWS")).disk)

        let running = row("RUNNING", start: "2026-12-17T12:40:00Z", stopsAt: "2026-12-17T16:17:00Z")
        XCTAssertEqual(AccountSandboxes.timeLine(running, now: now, timeZone: utc), "started 12:40 · 1h 17m left")
        XCTAssertEqual(AccountSandboxes.timeLine(running, now: now, timeZone: utc, withStart: false), "1h 17m left")
        XCTAssertEqual(AccountSandboxes.timeLine(row("RUNNING", stopsAt: "2026-12-17T16:17:00Z"), now: now, timeZone: utc), "1h 17m left")
    }

    func testChartMathAndHomeRowValue() throws {
        XCTAssertEqual(AccountSandboxes.chartTop(0), 1)
        XCTAssertEqual(AccountSandboxes.chartTop(5.7), 6)
        XCTAssertEqual(AccountSandboxes.chartTop(35.4), 40)
        XCTAssertEqual(AccountSandboxes.chartNumber(35.4), "35")
        XCTAssertEqual(AccountSandboxes.chartNumber(5.7), "5.7")
        XCTAssertEqual(AccountSandboxes.chartNumber(0.69), "0.69")
        XCTAssertEqual(AccountSandboxes.chartNumber(3.0), "3")
        XCTAssertEqual(AccountSandboxes.monthLabel("2026-12"), "December 2026")
        XCTAssertEqual(AccountSandboxes.dayLabel("2026-12", day: 15), "Dec 15")
        XCTAssertEqual(AccountSandboxes.daysInMonth("2026-12"), 31)
        XCTAssertEqual(AccountSandboxes.daysInMonth("2026-02"), 28)
        XCTAssertEqual(AccountSandboxes.shiftMonth("2026-12", by: 0), "2026-12")
        XCTAssertEqual(AccountSandboxes.shiftMonth("2026-12", by: -1), "2026-11")
        XCTAssertEqual(AccountSandboxes.shiftMonth("2026-01", by: -1), "2025-12")
        XCTAssertEqual(AccountSandboxes.shiftMonth("2026-12", by: 1), "2027-01")
        XCTAssertEqual(AccountSandboxes.dayDetailLabel(month: "2026-11", day: 30, today: nil, usage: SandboxDayUsage(day: "2026-11-30", coreHours: 1.5, sandboxes: 1)),
                       "Nov 30 · 1 sandbox: 1.5 core-hours")

        let usageWithMonthDays = SandboxUsage(
            asOf: "2026-12-05T12:05:54.609Z",
            months: [
                SandboxMonthUsage(month: "2026-12", coreHours: 2.0),
                SandboxMonthUsage(month: "2026-11", coreHours: 1.5, days: [SandboxDayUsage(day: "2026-11-30", coreHours: 1.5, sandboxes: 1)]),
            ],
            days: [SandboxDayUsage(day: "2026-12-05", coreHours: 2.0, sandboxes: 2)]
        )
        XCTAssertEqual(AccountSandboxes.monthDays(usage: usageWithMonthDays, month: "2026-12"),
                       [SandboxDayUsage(day: "2026-12-05", coreHours: 2.0, sandboxes: 2)])
        XCTAssertEqual(AccountSandboxes.monthDays(usage: usageWithMonthDays, month: "2026-11"),
                       [SandboxDayUsage(day: "2026-11-30", coreHours: 1.5, sandboxes: 1)])
        XCTAssertEqual(AccountSandboxes.monthDays(usage: usageWithMonthDays, month: "2026-09"), [])

        // Settings Home trailing value
        let offVal = AccountSandboxes.homeRowValue(enabled: false, rows: [])
        XCTAssertEqual(offVal?.text, "Off")
        XCTAssertEqual(offVal?.active, false)
        XCTAssertNil(AccountSandboxes.homeRowValue(enabled: true, rows: nil))
        XCTAssertNil(AccountSandboxes.homeRowValue(enabled: true, rows: []))
        let cap = try capture()
        let activeVal = AccountSandboxes.homeRowValue(enabled: true, rows: cap.sandboxes)
        XCTAssertEqual(activeVal?.text, "2 running")
        XCTAssertEqual(activeVal?.active, true)
        // Cancelled and stopped rows are settled: only the running one and the queued one count.
        let mixed = ["RUNNING", "QUEUED", "CANCELLED", "CANCELLED", "STOPPED"].enumerated().map { i, state in
            AccountSandbox(id: "s\(i)", state: state, imageRef: "orbit", createdAt: "2026-12-15T00:00:00Z")
        }
        XCTAssertEqual(AccountSandboxes.homeRowValue(enabled: true, rows: mixed)?.text, "1 running · 1 queued")
    }

    // MARK: - APIClient routes

    func testAPIClientSandboxRoutes() async throws {
        let capData = try Data(contentsOf: try repoRoot().appendingPathComponent("src/web/src/test/sandboxSettingsPayloads.json"))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: capData) as? [String: Any])
        let sandboxesData = try JSONSerialization.data(withJSONObject: try XCTUnwrap(json["sandboxes"]))
        let usageData = try JSONSerialization.data(withJSONObject: try XCTUnwrap(json["usageOff"]))
        let historyMap = try XCTUnwrap(json["history"] as? [String: Any])
        let failedID = try XCTUnwrap(try capture().sandboxes.first { $0.state == "FAILED" }?.id)
        let historyData = try JSONSerialization.data(withJSONObject: try XCTUnwrap(historyMap[failedID]))

        final class Seen: @unchecked Sendable { var calls: [(String, String)] = [] }
        let seen = Seen()
        AccountSandboxesProtocol.handler = { req in
            let method = req.httpMethod ?? ""
            let path = req.url?.path ?? ""
            seen.calls.append((method, path))
            if path == "/api/sandboxes/account" { return (200, sandboxesData) }
            if path == "/api/sandboxes/usage" { return (200, usageData) }
            if path == "/api/sandboxes/\(failedID)/history" { return (200, historyData) }
            if method == "DELETE" && path == "/api/sandboxes/sb-1" { return (200, Data("{}".utf8)) }
            return (404, Data())
        }

        let api = client()
        let rows = try await api.accountSandboxes()
        let usage = try await api.sandboxUsage()
        let events = try await api.sandboxHistory(failedID)
        try await api.deleteSandbox("sb-1")

        XCTAssertEqual(rows.count, 6)
        XCTAssertEqual(usage.months.count, 3)
        XCTAssertEqual(events.count, 2)
        XCTAssertEqual(seen.calls.map { "\($0.0) \($0.1)" }, [
            "GET /api/sandboxes/account",
            "GET /api/sandboxes/usage",
            "GET /api/sandboxes/\(failedID)/history",
            "DELETE /api/sandboxes/sb-1",
        ])
    }

    // MARK: - Copy parity & wiring

    func testCopyMatchesWebSandboxesPage() throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let page = try read("src/web/src/pages/settings/SandboxesPage.tsx")
        let index = try read("src/shared/src/settingsIndex.ts")
        let rows = try read("src/web/src/lib/sandboxRows.ts")

        let pageKeys: [(String, String)] = [
            (OrbitL10n.Settings.sandboxesPageDescription, AccountSandboxes.pageDescription),
            (OrbitL10n.Settings.sandboxesEnableTitle, AccountSandboxes.enableTitle),
            (OrbitL10n.Settings.sandboxesHeroNote, AccountSandboxes.heroNote),
            (OrbitL10n.Settings.sandboxesRunningAndPending, AccountSandboxes.runningAndPendingHeader),
            (OrbitL10n.Settings.sandboxesEmptyRunning, AccountSandboxes.emptyRunning),
            (OrbitL10n.Settings.sandboxesPrevMonth, AccountSandboxes.previousMonth),
            (OrbitL10n.Settings.sandboxesNextMonth, AccountSandboxes.nextMonth),
            (OrbitL10n.Settings.sandboxesHistory, AccountSandboxes.historyHeader),
            (OrbitL10n.Settings.sandboxesAllSandboxes, AccountSandboxes.allSandboxesLabel),
            (OrbitL10n.Settings.sandboxesEmptyHistory, AccountSandboxes.emptyHistory),
            (OrbitL10n.Settings.sandboxesStopTitle, AccountSandboxes.stopTitle),
            (OrbitL10n.Settings.sandboxesStopLinuxDesc, AccountSandboxes.stopDescription),
            (OrbitL10n.Settings.sandboxesCouldNotLoad, AccountSandboxes.couldNotLoad),
        ]
        for (key, value) in pageKeys {
            XCTAssertTrue(page.contains("t('\(key)'"), "SandboxesPage.tsx missing \(key)")
            XCTAssertEqual(en.t(key), value)
            XCTAssertFalse(zh.t(key).isEmpty)
        }
        XCTAssertTrue(index.contains("'\(AccountSandboxes.enableDescription)'"))
        XCTAssertTrue(rows.contains("t('settings.sandboxesTurnOffTitle')"))
        XCTAssertFalse(zh.t(OrbitL10n.Settings.sandboxesTurnOffTitle).isEmpty)
    }

    func testIOSSandboxesWiringAndConventions() throws {
        let sheet = try raw("src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsSheet.swift")
        XCTAssertTrue(sheet.contains("case .sandboxes:      SandboxesSettingsPage()"))
        XCTAssertTrue(sheet.contains("if row == .sandboxes { return model.user?.sandboxesAvailable == true }"))
        XCTAssertTrue(sheet.contains("await model.sandboxes?.load()"))

        let view = try raw("src/macos/OrbitApp/Sources/OrbitApp/Views/SandboxesSettingsView.swift")
        XCTAssertTrue(view.contains("struct SandboxesSettingsPage: View"))
        XCTAssertTrue(view.contains(".settingRow(\"sandboxesEnabled\")"))
        XCTAssertTrue(view.contains("SettingChangedLineView(key: \"sandboxesEnabled\")"))
        XCTAssertTrue(view.contains(".settingsAnchorScroll()"))
        XCTAssertTrue(view.contains(".orbitConfirmation("))
        XCTAssertTrue(view.contains("DragGesture(minimumDistance: 24)"), "must support swiping left/right to switch months")
        XCTAssertTrue(view.contains("value.startLocation.x >= 28"), "must preserve left-edge back-swipe")
        XCTAssertFalse(view.contains("SandboxMonthChart"), "By month section/chart must be removed")
        XCTAssertFalse(view.contains(".confirmationDialog("), "must use .orbitConfirmation, never .confirmationDialog")
        XCTAssertFalse(view.contains(".system(size:"), "must use Typography.swift semantic font tokens")

        let app = try raw("src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift")
        XCTAssertTrue(app.contains("private(set) var sandboxes: SandboxesModel?"))
        XCTAssertTrue(app.contains("sandboxes = SandboxesModel(baseURL: url, tokenStore: tokenStore)"))
    }

    func testResourceStripAndAndroidParityWithWeb() throws {
        let cap = try capture()
        let running = try XCTUnwrap(cap.sandboxes.first { $0.purpose?.contains("canary") == true })
        let strip = AccountSandboxes.sandboxResourceStrip(running)
        XCTAssertEqual(strip.cpu, "2 cores")
        XCTAssertEqual(strip.memory, "8 GB")
        XCTAssertEqual(strip.disk.detail, "1.2 / 20 GB")
        XCTAssertEqual(strip.disk.percent, 6)
        XCTAssertFalse(strip.disk.warn)

        let fullDisk = AccountSandbox(
            id: "full", state: "RUNNING", imageRef: "orbit-sandbox",
            cpuMillis: 2000, memoryMiB: 8192, diskGiB: 20,
            createdAt: "2026-12-05T00:00:00Z",
            diskUsedBytes: String(Int64(18.4 * 1_073_741_824))
        )
        let warnStrip = AccountSandboxes.sandboxResourceStrip(fullDisk)
        XCTAssertEqual(warnStrip.disk.detail, "18.4 / 20 GB")
        XCTAssertEqual(warnStrip.disk.percent, 92)
        XCTAssertTrue(warnStrip.disk.warn)
        XCTAssertEqual(AccountSandboxes.sandboxSizeLine(fullDisk), "2 cores · 8 GB · 20 GB disk")

        // Real Android capture
        struct AndroidCapture: Decodable {
            struct Bucket: Decodable { let account: AccountSandboxPage }
            let running: Bucket
            let purged: Bucket
        }
        let androidData = try Data(contentsOf: try repoRoot().appendingPathComponent("src/web/src/test/sandboxAndroidPayloads.json"))
        let androidCap = try JSONDecoder().decode(AndroidCapture.self, from: androidData)
        let androidRow = try XCTUnwrap(androidCap.running.account.items.first)
        XCTAssertTrue(androidRow.isAndroid)
        XCTAssertEqual(AccountSandboxes.machineLabel(androidRow), "Android · api36-phone")
        XCTAssertNil(AccountSandboxes.accountDiskLine(androidRow))
        XCTAssertEqual(AccountSandboxes.sandboxSizeLine(androidRow), "2 cores · 8 GB")
        XCTAssertEqual(AccountSandboxes.stopDescription(for: androidRow),
                       "It stops adding core-hours. The Android device and its data are discarded. It cannot be woken.")
        XCTAssertEqual(AccountSandboxes.turnOffQuestion(running: 1, android: 1).description,
                       "1 sandbox will stop. Android devices are discarded. Agents cannot create a sandbox or wake a Linux sandbox until you turn this on again.")
        XCTAssertEqual(AccountSandboxes.turnOffQuestion(running: 2, android: 1).description,
                       "2 sandboxes will stop. Android devices are discarded. Linux disks are kept for 30 days. Agents cannot create a sandbox or wake a Linux sandbox until you turn this on again.")

        let purgedAndroid = try XCTUnwrap(androidCap.purged.account.items.first)
        XCTAssertTrue(AccountSandboxes.stateLine(purgedAndroid).contains("Device discarded"))
    }

    /// The types on offer read the shared catalog keys the web's `SANDBOX_OS` maps each kind to, so a word
    /// re-worded at one end is re-worded at both; a kind this build does not know has no name rather than Linux's.
    func testTypesOfSandboxReadAsWeb() throws {
        let web = try String(contentsOf: try repoRoot().appendingPathComponent("src/web/src/lib/sandboxRows.ts"), encoding: .utf8)
        for os in SandboxOS.allCases {
            XCTAssertTrue(web.contains("\(os.rawValue): { name: '\(os.titleKey)', use: '\(os.useKey)' }"), os.rawValue)
            XCTAssertEqual(os.title(), os.title(.init(.zhHans)), "the system's name is its own in every language")
            XCTAssertNotEqual(os.use(), os.use(.init(.zhHans)), "\(os.rawValue) use is translated")
        }
        let usage = try JSONDecoder().decode(SandboxUsage.self, from: Data(
            #"{"asOf":"2026-12-22T00:00:00Z","months":[],"sandboxes":[],"kinds":["LINUX","WINDOWS"]}"#.utf8))
        XCTAssertEqual(usage.kinds, ["LINUX", "WINDOWS"])
        // Dropping the field gives what an apiserver from before kinds answered.
        let data = try Data(contentsOf: try repoRoot().appendingPathComponent("src/web/src/test/sandboxSettingsPayloads.json"))
        let json = try XCTUnwrap(try JSONSerialization.jsonObject(with: data) as? [String: Any])
        var old = try XCTUnwrap(json["emptyUsage"] as? [String: Any])
        old["kinds"] = nil
        let oldData = try JSONSerialization.data(withJSONObject: old)
        XCTAssertNil(try JSONDecoder().decode(SandboxUsage.self, from: oldData).kinds, "an older apiserver does not say")
        XCTAssertEqual(SandboxOS(kind: nil), .linux)
        XCTAssertNil(SandboxOS(kind: "PLAN9"))
    }

    /// One type's usage and pages as a real apiserver answered them (sandboxTypeFilterPayloads.json, docs/sandbox-design.md S39).
    func testOneTypeReadsItsOwnMonthsAndPages() async throws {
        struct Pages: Decodable { let active: AccountSandboxPage; let all: AccountSandboxPage }
        struct Answers: Decodable { let usage: SandboxUsage; let all: AccountSandboxPage; let byKind: [String: Pages] }
        let data = try Data(contentsOf: try repoRoot().appendingPathComponent("src/web/src/test/sandboxTypeFilterPayloads.json"))
        let answers = try JSONDecoder().decode(Answers.self, from: data)
        XCTAssertEqual(answers.usage.types, [.linux, .windows, .android, .macos])
        let macos = try XCTUnwrap(answers.usage.narrowed(to: .macos))
        XCTAssertEqual(macos.months.first?.coreHours, 10.003)
        XCTAssertEqual(macos.months.first?.days?.count, 4)
        let total = SandboxOS.allCases.compactMap { answers.usage.narrowed(to: $0)?.months.first?.coreHours }.reduce(0, +)
        XCTAssertEqual(total, try XCTUnwrap(answers.usage.months.first).coreHours, accuracy: 0.002)
        for os in SandboxOS.allCases {
            let page = try XCTUnwrap(answers.byKind[os.rawValue]).all
            XCTAssertEqual(page.kind, os.rawValue)
            XCTAssertEqual(page.items.count, page.total)
            XCTAssertTrue(page.items.allSatisfy(os.matches))
        }
        XCTAssertEqual(SandboxOS.macos.allLabel(), "All macOS sandboxes")
        XCTAssertEqual(SandboxOS.android.emptyRunning(), "No Android sandbox is running or starting.")
        XCTAssertEqual(SandboxOS.android.emptyHistory(), "No Android sandbox yet.")

        // An older apiserver: no usage by type, and a page that answers every type without naming one.
        let old = SandboxUsage(asOf: answers.usage.asOf, months: answers.usage.months, kinds: answers.usage.kinds)
        XCTAssertNil(old.narrowed(to: .macos))
        XCTAssertNil(answers.all.kind)
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
        let everyType = try JSONSerialization.data(withJSONObject: try XCTUnwrap(json["all"]))
        let ofType = try XCTUnwrap((json["byKind"] as? [String: Any])?["MACOS"] as? [String: Any])
        let macPage = try JSONSerialization.data(withJSONObject: try XCTUnwrap(ofType["all"]))
        final class Seen: @unchecked Sendable { var urls: [String] = [] }
        let seen = Seen()
        AccountSandboxesProtocol.handler = { req in seen.urls.append(req.url?.absoluteString ?? ""); return (200, macPage) }
        let page = try await client().accountSandboxesPage(cursor: "abc123", limit: 50, kind: .macos)
        XCTAssertEqual(page.total, 4)
        XCTAssertEqual(seen.urls, ["https://orbit.test/api/sandboxes/account/page?cursor=abc123&limit=50&kind=MACOS"])
        AccountSandboxesProtocol.handler = { _ in (200, everyType) }
        do {
            _ = try await client().accountSandboxesPage(kind: .macos)
            XCTFail("every type's rows must not pass for one type's")
        } catch {}
    }

    /// Both pages: the tiles are under the switch and over the usage, one type at a time, cleared two ways, and the
    /// switch's question stays about every sandbox.
    func testBothPagesNarrowToAType() throws {
        for (file, enableRow, account) in [("SandboxesSettingsView", "sandboxesEnableTitle", "allRows"),
                                           ("SettingsMacSandboxesPage", "enableCard(", "allActive")] {
            let view = try raw("src/macos/OrbitApp/Sources/OrbitApp/Views/\(file).swift")
            let enable = try XCTUnwrap(view.range(of: enableRow), file)
            let tiles = try XCTUnwrap(view.range(of: "SandboxTypeTiles("), file)
            let hero = try XCTUnwrap(view.range(of: "heroCard("), file)
            XCTAssertTrue(enable.lowerBound < tiles.lowerBound && tiles.lowerBound < hero.lowerBound, file)
            XCTAssertTrue(view.contains("pick(os == kind ? nil : os)"), file)
            XCTAssertTrue(view.contains("OrbitL10n.Settings.sandboxesShowAllTypes)) { pick(nil) }"), file)
            XCTAssertTrue(view.contains("byKind == nil ? nil :"), "\(file): an older server's tiles only inform")
            XCTAssertTrue(view.contains("stoppedByTurningOff(\(account))"), file)
        }
        let tiles = try raw("src/macos/OrbitApp/Sources/OrbitApp/Views/SandboxOSMark.swift")
        XCTAssertTrue(tiles.contains(".accessibilityAddTraits(os == selected ? .isSelected : [])"))
    }

    /// Windows sandboxes in Settings as a real apiserver answered them (sandboxWindowsPayloads.json), read as the web's
    /// `sandboxRows.ts` reads them (W7) and as the owner approved for the natives (W10 board).
    func testWindowsRowsReadAsWeb() throws {
        struct Scene: Decodable {
            struct Page: Decodable { let items: [AccountSandbox] }
            let active, all: Page
        }
        struct Capture: Decodable { let runningAndQueued, resettingAndStopping: Scene }
        let data = try Data(contentsOf: try repoRoot().appendingPathComponent("src/web/src/test/sandboxWindowsPayloads.json"))
        let cap = try JSONDecoder().decode(Capture.self, from: data)
        let utc = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let all = cap.runningAndQueued.all.items
        XCTAssertEqual(all.count, 4)
        for row in all {
            XCTAssertTrue(row.isWindows)
            XCTAssertTrue(row.isEphemeral)
            XCTAssertEqual(AccountSandboxes.machineLabel(row), "Windows · win11-dev")
            XCTAssertNil(AccountSandboxes.accountDiskLine(row))
            XCTAssertEqual(AccountSandboxes.sandboxSizeLine(row), "2 cores · 8 GB")
        }
        let running = try XCTUnwrap(all.first { $0.state == "RUNNING" })
        XCTAssertEqual(AccountSandboxes.stateLine(running), "Running")
        XCTAssertEqual(AccountSandboxes.stopDescription(for: running),
                       "It stops adding core-hours. Stopping this Windows sandbox deletes its files and installed programs.")
        let queued = try XCTUnwrap(all.first { $0.state == "QUEUED" })
        XCTAssertEqual(AccountSandboxes.queuedPlaceLine(queued), "Queued · position 2")
        XCTAssertTrue(AccountSandboxes.queuedLine(queued, timeZone: utc).hasPrefix("Queued: waiting for room since "))
        let purged = all.filter(\.deleted)
        XCTAssertEqual(purged.map { AccountSandboxes.stateLine($0) }.sorted(),
                       ["Stopped: its time ran out · Files deleted", "Stopped: stopped by you · Files deleted"])
        for row in purged {
            XCTAssertNil(AccountSandboxes.timeLine(row, now: .now), "nothing is kept, so nothing says until when")
            let line = try XCTUnwrap(AccountSandboxes.deletedLine(row, timeZone: utc))
            XCTAssertTrue(line.hasPrefix(AccountSandboxes.stateLine(row) + " on "), line)
        }
        XCTAssertEqual(AccountSandboxes.stateLine(AccountSandbox(id: "w", kind: "WINDOWS", state: "PURGED", imageRef: "win11",
                                                                 cpuMillis: 2000, diskGiB: 0, createdAt: "")),
                       "Stopped · Files deleted")

        let later = cap.resettingAndStopping.active.items
        let resetting = try XCTUnwrap(later.first { $0.state == "STOPPING" && $0.stopReason == nil })
        let stopping = try XCTUnwrap(later.first { $0.state == "STOPPING" && $0.stopReason != nil })
        XCTAssertEqual(AccountSandboxes.stateLine(resetting), "Resetting")
        XCTAssertEqual(AccountSandboxes.stateLine(stopping), "Stopping")
        // An Android device's reset reads the same (web W7).
        XCTAssertEqual(AccountSandboxes.stateLine(AccountSandbox(id: "a", kind: "ANDROID", state: "STOPPING",
                                                                 imageRef: "android", cpuMillis: 2000, diskGiB: 0,
                                                                 createdAt: "")), "Resetting")

        // Turning sandboxes off, word for word with web `turnOffQuestion`.
        XCTAssertEqual(AccountSandboxes.turnOffQuestion(running: 1, windows: 1).description,
                       "1 sandbox will stop. Windows sandboxes are discarded with their files and installed programs. Agents cannot create a sandbox or wake a Linux sandbox until you turn this on again.")
        XCTAssertEqual(AccountSandboxes.turnOffQuestion(running: 3, android: 1, windows: 1).description,
                       "3 sandboxes will stop. Android devices are discarded. Windows sandboxes are discarded with their files and installed programs. Linux disks are kept for 30 days. Agents cannot create a sandbox or wake a Linux sandbox until you turn this on again.")
        let rows = try read("src/web/src/lib/sandboxRows.ts")
        XCTAssertTrue(rows.contains("t('settings.sandboxesTurnOffWindowsDiscarded')"))
        XCTAssertTrue(rows.contains("t('settings.sandboxesTurnOffMacosDiscarded')"))
        XCTAssertTrue(rows.contains("t('settings.sandboxesTurnOffWindowsAndMacosDiscarded')"))
        XCTAssertTrue(rows.contains("t('settings.sandboxesWindowsStopCopy')"))
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Settings.sandboxesWindowsStopCopy), AccountSandboxes.windowsStopCopy)

        // The switch's description: the owner's choice (W10 Q1), the same words as web's settingsIndex.ts.
        XCTAssertEqual(AccountSandboxes.enableDescription,
                       "Agents can create Orbit Cloud sandboxes and wake stopped Linux sandboxes for this account. Turning this off stops every running sandbox. Linux disks are kept for 30 days. Android devices are discarded. Windows and macOS sandboxes are discarded with their files and installed programs.")

        // Both Settings pages count Android, Windows and macOS apart when they ask.
        for page in ["SettingsMacSandboxesPage.swift", "SandboxesSettingsView.swift"] {
            let view = try raw("src/macos/OrbitApp/Sources/OrbitApp/Views/" + page)
            XCTAssertTrue(view.contains("windows: stopping.filter(\\.isWindows).count,"), page)
            XCTAssertTrue(view.contains("macos: stopping.filter(\\.isMacos).count,"), page)
            XCTAssertTrue(view.contains("Text(AccountSandboxes.stopDescription(for: row, l10n: l10n))"), page)
        }
    }

    /// macOS sandboxes in Settings as a real apiserver answered them (sandboxMacosPayloads.json), in the words of the
    /// owner's board (docs/mocks/macos-sandbox).
    func testMacosRowsReadAsWeb() throws {
        struct Scene: Decodable {
            struct Page: Decodable { let items: [AccountSandbox] }
            let active, all: Page
            let usage: SandboxUsage
        }
        struct Capture: Decodable { let runningAndQueued, resettingAndStopping, locked: Scene }
        let cap = try JSONDecoder().decode(Capture.self, from: Data(contentsOf: try repoRoot().appendingPathComponent("src/web/src/test/sandboxMacosPayloads.json")))
        // The server keeps a queued one out of History, so it is on the active page alone.
        let queued = try XCTUnwrap(cap.runningAndQueued.active.items.first { $0.state == "QUEUED" })
        let all = cap.runningAndQueued.all.items + [queued]
        XCTAssertEqual(cap.runningAndQueued.usage.kinds, ["LINUX", "MACOS"])
        XCTAssertEqual(all.count, 5)
        for row in all {
            XCTAssertTrue(row.isMacos)
            XCTAssertTrue(row.isEphemeral)
            XCTAssertEqual(AccountSandboxes.machineLabel(row), "macOS · macos26-dev")
            XCTAssertNil(AccountSandboxes.accountDiskLine(row))
            XCTAssertEqual(AccountSandboxes.sandboxSizeLine(row), "4 cores · 6 GB")
        }
        XCTAssertEqual(AccountSandboxes.stopDescription(for: try XCTUnwrap(all.first { $0.state == "RUNNING" })),
                       "It stops adding core-hours. Stopping this macOS sandbox deletes its files and installed programs.")
        XCTAssertEqual(AccountSandboxes.queuedPlaceLine(queued), "Queued · position 2")
        XCTAssertEqual(all.filter(\.deleted).map { AccountSandboxes.stateLine($0) }.sorted(),
                       ["Stopped · Files deleted", "Stopped: its time ran out · Files deleted", "Stopped: stopped by you · Files deleted"])
        XCTAssertEqual(Set(cap.resettingAndStopping.active.items.map { AccountSandboxes.stateLine($0) }), ["Resetting", "Stopping"])
        let failed = try XCTUnwrap(cap.locked.all.items.first { $0.state == "FAILED" })
        XCTAssertEqual(AccountSandboxes.failureLine(failed), "Failed: The Mac that runs macOS sandboxes is locked. Unlock it, then create the sandbox again")
        XCTAssertEqual(AccountSandboxes.turnOffQuestion(running: 2, macos: 2).description,
                       "2 sandboxes will stop. macOS sandboxes are discarded with their files and installed programs. Agents cannot create a sandbox or wake a Linux sandbox until you turn this on again.")
        XCTAssertTrue(AccountSandboxes.turnOffQuestion(running: 3, android: 1, windows: 1, macos: 1).description
            .contains("Android devices are discarded. Windows and macOS sandboxes are discarded with their files and installed programs."))
        XCTAssertTrue(try read("src/web/src/lib/sandboxRows.ts").contains("t('settings.sandboxesMacosStopCopy')"))
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Settings.sandboxesMacosStopCopy), AccountSandboxes.macosStopCopy)
    }

    func testAPIClientAccountSandboxesPageRoute() async throws {
        let androidData = try Data(contentsOf: try repoRoot().appendingPathComponent("src/web/src/test/sandboxAndroidPayloads.json"))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: androidData) as? [String: Any])
        let runningBucket = try XCTUnwrap(json["running"] as? [String: Any])
        let pageData = try JSONSerialization.data(withJSONObject: try XCTUnwrap(runningBucket["account"]))

        final class Seen: @unchecked Sendable { var urls: [String] = [] }
        let seen = Seen()
        AccountSandboxesProtocol.handler = { req in
            seen.urls.append(req.url?.absoluteString ?? "")
            return (200, pageData)
        }

        let api = client()
        let activePage = try await api.accountSandboxesPage(scope: "active")
        let historyPage = try await api.accountSandboxesPage(cursor: "abc123", limit: 50)

        XCTAssertEqual(activePage.total, 2)
        XCTAssertEqual(activePage.items.count, 2)
        XCTAssertEqual(historyPage.items.first?.isAndroid, true)
        XCTAssertEqual(seen.urls, [
            "https://orbit.test/api/sandboxes/account/page?scope=active",
            "https://orbit.test/api/sandboxes/account/page?cursor=abc123&limit=50",
        ])
    }

    func testMacOSSandboxesWiringAndConventions() throws {
        let pages = try raw("src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsMacPage.swift")
        XCTAssertTrue(pages.contains("case general, notifications, appearance, storage, sandboxes,"))
        XCTAssertTrue(pages.contains("case .sandboxes: return SettingsHome.title(.sandboxes, l10n: l10n)"))
        XCTAssertTrue(pages.contains("case .sandboxes: return SettingsHome.systemImage(.sandboxes)"))
        XCTAssertTrue(pages.contains("case .sandboxes: return AccountSandboxes.pageDescription"))

        let shell = try raw("src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsMacShell.swift")
        XCTAssertTrue(shell.contains("group(l10n.t(OrbitL10n.Settings.groupResources), pages: SettingsMacPage.resources(model))"))
        XCTAssertTrue(pages.contains("$0 != .sandboxes || model.user?.sandboxesAvailable == true"))
        XCTAssertTrue(shell.contains("case .sandboxes: SettingsMacSandboxesPage()"))

        let app = try raw("src/macos/OrbitApp/Sources/OrbitApp/AppModel.swift")
        XCTAssertTrue(app.contains("case .sandboxes:     openSettings(page: .sandboxes)"))

        let macView = try raw("src/macos/OrbitApp/Sources/OrbitApp/Views/SettingsMacSandboxesPage.swift")
        XCTAssertTrue(macView.contains("struct SettingsMacSandboxesPage: View"))
        XCTAssertTrue(macView.contains(".settingRow(\"sandboxesEnabled\")"))
        XCTAssertTrue(macView.contains("SettingChangedLineView(key: \"sandboxesEnabled\")"))
        XCTAssertTrue(macView.contains(".settingsAnchorScroll()"))
        XCTAssertTrue(macView.contains(".orbitConfirmation("))
        XCTAssertTrue(macView.contains("loadActiveAndUsage()"))
        XCTAssertTrue(macView.contains("loadHistoryFirstPage()"))
        XCTAssertTrue(macView.contains("loadMoreHistory()"))
        XCTAssertFalse(macView.contains(".confirmationDialog("), "must use .orbitConfirmation, never .confirmationDialog")
        XCTAssertFalse(macView.contains(".system(size:"), "must use Typography.swift semantic font tokens")
    }
}
