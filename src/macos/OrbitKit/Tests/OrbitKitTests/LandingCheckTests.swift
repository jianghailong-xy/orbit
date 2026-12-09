import Foundation
import XCTest
@testable import OrbitKit

final class LandingCheckTests: XCTestCase {
    func testEveryWebCopyKeyHasAnExactNativeCounterpart() throws {
        var root = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        while !FileManager.default.fileExists(atPath: root.appendingPathComponent("src/web/src/lib/landingCheck.ts").path) {
            let parent = root.deletingLastPathComponent()
            guard parent != root else { return XCTFail("Missing web copy source") }
            root = parent
        }
        let web = try String(contentsOf: root.appendingPathComponent("src/web/src/lib/landingCheck.ts"), encoding: .utf8)
        // Every copy object the web declares, each held key by key: a key two objects share (`COMMAND`,
        // `LABEL`) is held in each of them, and an object this table does not know fails. (This guard
        // came with main's second port of revision 42 part two; kept, pointed at this client's words.)
        let objects: [String: [(String, String)]] = [
            "LANDING_CHECK_COPY": [
                ("LABEL", LandingCheckCopy.label),
                ("CONFIRM_TITLE", LandingCheckCopy.confirmTitle),
                ("CONFIRM_ACTION", LandingCheckCopy.confirmAction),
                ("APPLIES", LandingCheckCopy.applies),
                ("WAITING", LandingCheckCopy.waiting),
                ("RESUMES", LandingCheckCopy.resumes),
                ("BASELINE_BODY", LandingCheckCopy.baselineBody),
                ("HELD", LandingCheckCopy.held),
                ("UPSTREAM", LandingCheckCopy.upstream),
                ("TIP", LandingCheckCopy.tip),
                ("BASELINE", LandingCheckCopy.baseline),
                ("VIEW_HELD", LandingCheckCopy.viewHeld),
            ],
        ]
        let block = try NSRegularExpression(pattern: "(?s)export const ([A-Z_]+) = \\{\\n(.*?)\\n\\} as const;")
        let entry = try NSRegularExpression(pattern: "(?m)^  ([A-Z_]+): '([^']*)',")
        var declared: [String: [String: String]] = [:]
        for match in block.matches(in: web, range: NSRange(web.startIndex..., in: web)) {
            guard let name = Range(match.range(at: 1), in: web).map({ String(web[$0]) }),
                  let bodyRange = Range(match.range(at: 2), in: web) else { continue }
            let body = String(web[bodyRange])
            var keys: [String: String] = [:]
            for row in entry.matches(in: body, range: NSRange(body.startIndex..., in: body)) {
                guard let key = Range(row.range(at: 1), in: body), let value = Range(row.range(at: 2), in: body) else { continue }
                XCTAssertNil(keys[String(body[key])], "\(name) declares \(body[key]) twice")
                keys[String(body[key])] = String(body[value])
            }
            declared[name] = keys
        }
        XCTAssertEqual(Set(declared.keys), Set(objects.keys), "A copy object without a native counterpart must fail")
        for (name, pairs) in objects {
            let keys = declared[name] ?? [:]
            XCTAssertEqual(Set(keys.keys), Set(pairs.map { $0.0 }), "A missing parity counterpart in \(name) must fail")
            for (key, value) in pairs { XCTAssertEqual(keys[key], value, "\(name).\(key)") }
        }
        // Dead v1 copy objects are pruned from landingCheck.ts.
        for pruned in ["LANDING_MODE_COPY", "LANDING_CHECK_ORIGIN_COPY", "CHANGES_COPY", "TASK_EXEMPT_COPY"] {
            XCTAssertFalse(web.contains(pruned), "\(pruned) must be removed from landingCheck.ts")
        }
        XCTAssertEqual(LandingCheckCopy.title("project/payments"), "Baseline checks failing on project/payments")
    }

    func testConfirmationSnapshotPreservesOmittedFields() throws {
        let input = try JSONDecoder().decode(JSONValue.self, from: Data("""
            {"currentLandingCheckCommand":"  make fast  ","currentLandingCheckTimeoutSeconds":300,
             "currentMergeCheckCommand":"make all","currentMergeCheckTimeoutSeconds":900,
             "landingCheckTimeoutSeconds":null}
            """.utf8))
        let preview = try XCTUnwrap(Approvals.mergeCheckChangePreview(toolName: "orbit_project_update_integration", from: input))
        XCTAssertEqual(preview.commandLine("landing", after: true), "  make fast  ")
        XCTAssertEqual(preview.commandLine("merge", after: true), "make all")
        XCTAssertEqual(preview.budgetLine("landing", after: false), "300 seconds")
        XCTAssertNil(preview.budgetLine("landing", after: true))
    }

    func testThreeLandingVerdictsAndBothAttributionsHaveSeparateRows() {
        for text in ["Landing check passed · 14m", "Landing check failed · exit 1 · 14m",
                     "Landing check skipped · only exempt paths changed"] {
            for verdict in ["also fails", "passes"] {
                let attribution = "Checked the project branch with main, without this task · " + verdict
                let entries = [IntegrationTimelineEntry(kind: "CHECK_FINISHED", check: LandingTimelineCheck(name: "LANDING_CHECK", index: 1), text: text),
                    IntegrationTimelineEntry(kind: "CHECK_FINISHED", check: LandingTimelineCheck(name: "LANDING_CHECK", index: 2),
                        data: ["scope": .string("BASELINE")], text: attribution)]
                let rows = LandingSteps.steps(entries, kind: "LAND_TASK")
                XCTAssertEqual(rows.map(\.key), ["check:LANDING_CHECK", "check:BASELINE"])
                XCTAssertEqual(rows.map { $0.summary.text }, [text, attribution])
                XCTAssertEqual(rows.first?.name, "Landing check")
            }
        }
    }

    func testBaselineCardReadsTheMeasuredTreeAndHeldTasks() throws {
        let row = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data("""
            {"itemId":"b1","kind":"INTEGRATION_CHECK_FAILED","title":"Baseline red",
             "waitingSince":"2026-11-11T00:00:00Z","baseline":{"upstreamSha":"u","targetSha":"t",
             "mergeTreeSha":"m","check":{"name":"LANDING_CHECK","command":"make fast"}},"heldTaskIds":["t1","t2"]}
            """.utf8))
        XCTAssertEqual(row.heldTaskIds, ["t1", "t2"])
        guard case .rows(let block) = ExceptionCards.facts(row) else { return XCTFail("Missing baseline card") }
        XCTAssertEqual(block.rows.map(\.label), ["", "Landings on hold", "Upstream", "Project tip", "Combined baseline", "Landing check", ""])
        XCTAssertEqual(block.rows.map(\.value), [LandingCheckCopy.baselineBody, "2", "u", "t", "m", "make fast", LandingCheckCopy.resumes])
    }
    func testEscalatedBaselineItemKeepsTheBaselineCardNotWhoFixes() throws {
        let row = try JSONDecoder().decode(ProjectOpenItemRow.self, from: Data("""
            {"itemId":"b1","kind":"INTEGRATION_CHECK_FAILED","title":"Baseline red","assignee":"OWNER",
             "assigneeReason":"ESCALATED","escalatedAt":"2026-11-11T00:06:00Z","taskId":"t0",
             "waitingSince":"2026-11-11T00:00:00Z","facts":{"targetRef":"refs/heads/project/payments"},
             "baseline":{"upstreamSha":"u","targetSha":"t",
             "mergeTreeSha":"m","check":{"name":"LANDING_CHECK","command":"make fast"}},"heldTaskIds":["t1","t2"]}
            """.utf8))
        XCTAssertEqual(row.assignee, .owner)
        XCTAssertEqual(row.assigneeReason, .escalated)
        XCTAssertFalse(ExceptionCards.whoFixesIt(row), "A baseline item keeps its own card once escalated")
        XCTAssertEqual(ExceptionCards.headingLine(row), "Baseline checks failing on project/payments")
        guard case .rows(let block) = ExceptionCards.facts(row) else { return XCTFail("Missing baseline card") }
        XCTAssertEqual(block.rows.map(\.label), ["", "Landings on hold", "Upstream", "Project tip", "Combined baseline", "Landing check", ""])
        XCTAssertEqual(block.rows.map(\.value), [LandingCheckCopy.baselineBody, "2", "u", "t", "m", "make fast",
                                                 "Landings resume automatically when this open item is resolved."])
        // One "View held tasks" link per held task: the card draws one per id.
        XCTAssertEqual(LandingCheckCopy.viewHeld, "View held tasks")
        XCTAssertEqual(row.heldTaskIds, ["t1", "t2"])
    }
    func testScopeRecoveryNeverAssignsNewestResultsToAnotherAttemptClaimOrRound() {
        let entry = IntegrationTimelineEntry(kind: "CHECK_FINISHED", claim: 2, round: 3,
            check: LandingTimelineCheck(name: "LANDING_CHECK", index: 1), data: ["exitCode": .int(1), "expectedExitCode": .int(0)],
            text: "Landing check failed · exit 1 · 14m")
        let landing = SessionLandingView(checks: [LandingCheckResult(scope: "BASELINE")],
            currentAttempt: SessionLandingAttempt(jobId: "new", kind: "LAND_TASK", state: "CHECK_FAILED", round: 3, claim: 2))
        let scoped = LandingCheckCopy.scopedEntries([entry], landing: landing, jobID: "new")
        XCTAssertEqual(LandingCheckCopy.timelineText(scoped[0]), "Checked the project branch with main, without this task · also fails")
        XCTAssertEqual(LandingCheckCopy.scopedEntries([entry], landing: landing, jobID: "old"), [entry])
        let explicit = IntegrationTimelineEntry(kind: "CHECK_FINISHED", claim: 2, round: 3,
            check: entry.check, data: ["scope": .string("TASK"), "exitCode": .int(1), "expectedExitCode": .int(0)], text: entry.text)
        XCTAssertEqual(LandingCheckCopy.scopedEntries([explicit], landing: landing, jobID: "new"), [explicit],
                       "Event scope wins over a conflicting result-array scope")
        let server = IntegrationTimelineEntry(kind: "CHECK_FINISHED", claim: 1, round: 1,
            check: entry.check, data: ["scope": .string("BASELINE"), "exitCode": .int(0), "expectedExitCode": .int(0)],
            text: "Checked the project branch with main, without this task · passes")
        XCTAssertEqual(LandingCheckCopy.timelineText(LandingCheckCopy.scopedEntries([server], landing: landing, jobID: "old")[0]), server.text)
        let earlier = SessionLandingView(checks: landing.checks,
            currentAttempt: SessionLandingAttempt(jobId: "new", kind: "LAND_TASK", state: "CHECK_FAILED", round: 3, claim: 3))
        XCTAssertEqual(LandingCheckCopy.scopedEntries([entry], landing: earlier, jobID: "new"), [entry])
    }

}
