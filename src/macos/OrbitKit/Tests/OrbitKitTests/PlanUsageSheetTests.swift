import Foundation
import XCTest
@testable import OrbitKit

/// The phone's Plan usage sheet for an Antigravity login as agy 1.4.12 reported one on 2026-11-01:
/// four buckets with all left, and Gemini 4 Argon's own weekly bucket spent. The sheet is tall enough
/// for every bucket's id line, and a spent window's bar is full and red rather than an empty track.
final class PlanUsageSheetTests: XCTestCase {
    private func antigravity() throws -> PlanUsageSnapshot {
        let json = """
        {"provider": "antigravity", "buckets": [
          {"id": "gemini-weekly", "window": "weekly", "remainingFraction": 1, "resetTime": "2026-11-08T01:45:00Z"},
          {"id": "gemini-5h", "window": "5h", "remainingFraction": 1, "resetTime": "2026-11-01T06:45:00Z"},
          {"id": "3p-weekly", "window": "weekly", "remainingFraction": 1, "resetTime": "2026-11-08T01:45:00Z"},
          {"id": "3p-5h", "window": "5h", "remainingFraction": 1, "resetTime": "2026-11-01T06:45:00Z"},
          {"id": "gemini-argon-wtu-weekly", "window": "weekly", "remainingFraction": 0,
           "resetTime": "2026-11-07T17:41:35Z"}]}
        """
        return try JSONDecoder().decode(PlanUsageSnapshot.self, from: Data(json.utf8))
    }

    func testOnlyTheSpentBucketIsSpent() throws {
        let rows = try antigravity().rows
        XCTAssertEqual(rows.map(\.spent), [false, false, false, false, true])
        XCTAssertEqual(rows.last?.percent, 100, "it reads 100% used")
        // A window that counts what is used is spent at 100% used, and not a hair before.
        XCTAssertTrue(PlanUsageRow(key: "five_hour", label: "5h limit", groupLabel: nil,
                                   window: PlanUsageWindow(utilization: 100)).spent)
        XCTAssertFalse(PlanUsageRow(key: "five_hour", label: "5h limit", groupLabel: nil,
                                    window: PlanUsageWindow(utilization: 99.6)).spent)
    }

    func testEveryBucketsIdLineIsInTheSheetsHeight() throws {
        let rows = try antigravity().rows
        XCTAssertEqual(PlanUsageSheetLayout.rowsHeight(rows), 5 * (66 + 21))
        // A row without an id line keeps the height it had.
        XCTAssertEqual(PlanUsageSheetLayout.rowsHeight([
            PlanUsageRow(key: "five_hour", label: "5h limit", groupLabel: nil, window: PlanUsageWindow(utilization: 6)),
            PlanUsageRow(key: "seven_day", label: "Weekly limit", groupLabel: nil, window: PlanUsageWindow(utilization: 40)),
        ]), 2 * 66)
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
        throw NSError(domain: "PlanUsageSheetTests", code: 1,
                      userInfo: [NSLocalizedDescriptionKey: "\(relative) not found"])
    }

    /// The owner's composer on 2026-11-01: Gemini 3.8 Flash read Gemini 4 Argon's spent
    /// week. The pill's number is the bucket the session's model spends (web `modelPlanUsage`).
    func testThePillReadsTheBucketTheSessionsModelSpends() throws {
        let json = """
        {"provider": "antigravity", "buckets": [
          {"id": "gemini-weekly", "window": "weekly", "remainingFraction": 0.97, "resetTime": "2026-11-08T12:28:16Z"},
          {"id": "gemini-5h", "window": "5h", "remainingFraction": 0.93, "resetTime": "2026-11-01T17:28:16Z"},
          {"id": "3p-weekly", "window": "weekly", "remainingFraction": 1, "resetTime": "2026-11-08T12:40:00Z"},
          {"id": "3p-5h", "window": "5h", "remainingFraction": 1, "resetTime": "2026-11-01T17:40:00Z"},
          {"id": "gemini-argon-wtu-weekly", "window": "weekly", "remainingFraction": 0,
           "resetTime": "2026-11-07T17:41:35Z"}]}
        """
        let usage = try JSONDecoder().decode(PlanUsageSnapshot.self, from: Data(json.utf8))
        // When it was read: every reset above still to come.
        let taken = ISO8601DateFormatter().date(from: "2026-11-01T13:00:00Z")!
        let flash = try XCTUnwrap(usage.bindingRow(at: taken, model: "gemini-3.8-flash"))
        XCTAssertEqual(flash.key, "gemini-5h")
        XCTAssertEqual(flash.percent, 7)
        XCTAssertFalse(flash.spent)
        XCTAssertEqual(usage.bindingRow(at: taken, model: "claude-opus-5-5")?.key, "3p-weekly")
        XCTAssertEqual(usage.bindingRow(at: taken, model: "gemini-4-argon")?.key, "gemini-argon-wtu-weekly")
        // agy's own default model, which the session does not name: every bucket, as before.
        XCTAssertEqual(usage.bindingRow(at: taken, model: "")?.key, "gemini-argon-wtu-weekly")
        XCTAssertEqual(usage.bindingRow(at: taken)?.key, "gemini-argon-wtu-weekly")
        // An Ultra plan's Argon has no group of its own, and spends the Gemini group's.
        XCTAssertEqual(PlanUsageBucket.spent(by: "gemini-4-argon", of: Array(try XCTUnwrap(usage.buckets).prefix(4))).map(\.id),
                       ["gemini-weekly", "gemini-5h"])
        // The composer's pill and /status ask with the session's model.
        let app = "src/macos/OrbitApp/Sources/OrbitApp/"
        let composer = try source(app + "Views/ComposerView.swift")
        XCTAssertTrue(composer.contains("FooterPlanUsage(usage: usage, model: console.modelID,"))
        XCTAssertTrue(composer.contains("var row: PlanUsageRow? { usage.bindingRow(model: model) }"))
        XCTAssertTrue(try source(app + "ConsoleModel.swift").contains("let primary = planUsage?.bindingRow(model: modelID)"))
    }

    func testTheViewsDrawTheSheetAndTheBarsThisWay() throws {
        let views = "src/macos/OrbitApp/Sources/OrbitApp/Views/"
        let composer = try source(views + "ComposerView.swift")
        XCTAssertTrue(composer.contains("120 + PlanUsageSheetLayout.rowsHeight(usage.currentRows())"),
                      "the phone sheet's detent counts each row's id line")
        XCTAssertFalse(composer.contains("usage.rows.count * 66"))
        XCTAssertEqual(composer.components(separatedBy: "spent: row.spent)").count - 1, 2,
                       "the composer pill's bar and the sheet's bars both draw a spent window")
        XCTAssertTrue(composer.contains("private var fraction: CGFloat { spent ? 1 :"))
        XCTAssertTrue(composer.contains("Capsule().fill(spent ? Color.red :"))
        let runner = try source(views + "RunnerPageParts.swift")
        XCTAssertTrue(runner.contains("RunnerGauge(fraction: row.spent ? 1 :"),
                      "and so does the engine page's window row")
        XCTAssertTrue(runner.contains("tint: row.spent ? RunnerInk.red :"))
    }

    func testDisplayGroupsAntigravityByFamilyAndCodexByLimitBucket() throws {
        let agy = try antigravity()
        let groups = PlanUsageDisplayGroup.group(agy.rows, provider: agy.provider)
        XCTAssertEqual(groups.map(\.header), ["Gemini", "Third-party (3P)", "gemini-argon-wtu"])
        XCTAssertEqual(groups.map { $0.rows.map(\.label) }, [["Weekly", "5-hour"], ["Weekly", "5-hour"], ["Weekly"]])

        let codexJson = """
        {"provider": "codex", "rateLimits": [
          {"limitId": "codex", "primary": {"utilization": 23, "windowDurationMins": 300},
           "secondary": {"utilization": 64, "windowDurationMins": 10080}},
          {"limitId": "spark", "limitName": "Spark", "primary": {"utilization": 10, "windowDurationMins": 300},
           "secondary": {"utilization": 50, "windowDurationMins": 10080}}]}
        """
        let codex = try JSONDecoder().decode(PlanUsageSnapshot.self, from: Data(codexJson.utf8))
        let codexGroups = PlanUsageDisplayGroup.group(codex.rows, provider: codex.provider)
        XCTAssertEqual(codexGroups.map(\.header), [nil, "Spark limit"])
        XCTAssertEqual(codexGroups.map(\.rows.count), [2, 2])
    }

    /// The engine page's list names the buckets in the sheet's words, once a group.
    func testHeadedRowsNameEachGroupOnItsFirstRow() throws {
        let agy = try antigravity()
        let rows = PlanUsageDisplayGroup.headed(agy.rows, provider: agy.provider)
        XCTAssertEqual(rows.map(\.groupLabel), ["Gemini", nil, "Third-party (3P)", nil, "gemini-argon-wtu"])
        XCTAssertEqual(rows.map(\.percent), PlanUsageDisplayGroup.group(agy.rows, provider: agy.provider)
            .flatMap(\.rows).map(\.percent))
        let views = "src/macos/OrbitApp/Sources/OrbitApp/Views/"
        XCTAssertTrue(try source(views + "RunnerEnginePage.swift")
            .contains("PlanUsageDisplayGroup.headed(windows, provider: engine)"))
        XCTAssertTrue(try source(views + "RunnerPageParts.swift")
            .contains("PlanUsageDisplayGroup.headed(windows, provider: health.engine)"))
    }

    func testResetsShortMatchesWebFormat() throws {
        let tz = try XCTUnwrap(TimeZone(identifier: "UTC"))
        let now = try XCTUnwrap(RelativeTime.parse("2026-11-01T13:00:00Z"))
        XCTAssertEqual(RunnerPageFormat.resetsShort("2026-11-01T17:28:00Z", now: now, timeZone: tz), "5:28 PM")
        XCTAssertEqual(RunnerPageFormat.resetsShort("2026-11-08T01:45:00Z", now: now, timeZone: tz), "Nov 8")
        XCTAssertNil(RunnerPageFormat.resetsShort("not-a-date", now: now, timeZone: tz))
    }

    func testMacPlanUsageIndicatorHasFullPillHitShapeAndWebPopoverFeatures() throws {
        let composer = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")
        XCTAssertTrue(composer.contains(".contentShape(RoundedRectangle(cornerRadius: 6, style: .continuous))"),
                      "macOS PlanUsageIndicator must expose the full pill as a clickable hit shape")
        XCTAssertTrue(composer.contains(".orbitHoverPopover(id: popoverID, isPresented: $isPresented, side: .top, align: .end)"),
                      "macOS Plan usage and Context gauges open their popover directly on hover and click")
        XCTAssertTrue(composer.contains("PlanUsageOtherAccountsSection("),
                      "macOS Plan usage popover lists other accounts like web")
        XCTAssertTrue(composer.contains("CodexResetCreditCard(console: resetConsole, onRequestReset:"),
                      "macOS Plan usage popover renders CodexResetCreditCard when available")
    }
}
