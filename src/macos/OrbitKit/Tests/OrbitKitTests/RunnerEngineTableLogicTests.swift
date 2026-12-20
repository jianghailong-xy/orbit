import XCTest
@testable import OrbitKit

final class RunnerEngineTableLogicTests: XCTestCase {

    private let now = Date(timeIntervalSince1970: 1_800_000_000) // 2027-01-15T08:00:00Z
    private let utc = TimeZone(secondsFromGMT: 0)!

    private func decodeRunner(_ json: String) throws -> Runner {
        try JSONDecoder().decode(Runner.self, from: Data(json.utf8))
    }

    // MARK: - Group open persistence

    func testGroupOpenStorageRoundTrip() {
        let keyA = RunnerEngineTableLogic.groupKey(runnerID: "r1", engine: "claude")
        let keyB = RunnerEngineTableLogic.groupKey(runnerID: "r1", engine: "codex")
        var stored = ""
        XCTAssertFalse(RunnerEngineTableLogic.isGroupOpen(keyA, in: stored))
        stored = RunnerEngineTableLogic.settingGroup(keyA, open: true, in: stored)
        XCTAssertTrue(RunnerEngineTableLogic.isGroupOpen(keyA, in: stored))
        XCTAssertFalse(RunnerEngineTableLogic.isGroupOpen(keyB, in: stored))
        stored = RunnerEngineTableLogic.settingGroup(keyB, open: true, in: stored)
        XCTAssertTrue(RunnerEngineTableLogic.isGroupOpen(keyA, in: stored))
        XCTAssertTrue(RunnerEngineTableLogic.isGroupOpen(keyB, in: stored))
        stored = RunnerEngineTableLogic.settingGroup(keyA, open: false, in: stored)
        XCTAssertFalse(RunnerEngineTableLogic.isGroupOpen(keyA, in: stored))
        XCTAssertTrue(RunnerEngineTableLogic.isGroupOpen(keyB, in: stored))
    }

    // MARK: - Multi-account grouping & folded summary

    func testClaudeMultipleAccountsGroupAndFoldedSummary() throws {
        let runner = try decodeRunner("""
        {"id":"r1","name":"box","status":"ONLINE","online":true,
         "lastHeartbeatAt":"2027-01-15T07:59:50Z",
         "engines":[
           {"engine":"claude","installed":true,"version":"2.1.353 (Claude Code)","auth":"yes",
            "accounts":[
              {"id":"default","home":"/home/me/.claude","auth":"yes","fingerprintPrefix":"cxa1_aaaa"},
              {"id":"work","name":"Work","home":"/home/me/.orbit/claude-accounts/work","auth":"yes","fingerprintPrefix":"cxa1_bbbb"},
              {"id":"paused","name":"Personal","home":"/home/me/.orbit/claude-accounts/paused","auth":"yes","pausedUntil":"2099-01-01T00:00:00Z"},
              {"id":"out","name":"Team","home":"/home/me/.orbit/claude-accounts/out","auth":"no"}
            ]}
         ],
         "planUsage":{"provider":"claude",
           "fiveHour":{"utilization":62,"resetsAt":"2027-01-15T12:00:00Z"},
           "sevenDay":{"utilization":33,"resetsAt":"2027-01-20T00:00:00Z"},
           "accounts":{
             "work":{"provider":"claude","fiveHour":{"utilization":10,"resetsAt":"2027-01-15T12:00:00Z"},
                     "sevenDay":{"utilization":20,"resetsAt":"2027-01-20T00:00:00Z"}}
           },
           "fetchedAt":"2027-01-15T07:55:00Z"}}
        """)
        let health = try XCTUnwrap(runner.engines?.first)
        let accounts = RunnerEngineTableLogic.groupAccounts(health, runner: runner)
        XCTAssertEqual(accounts.map(\.id), ["default", "work", "paused", "out"])

        let summary = try XCTUnwrap(RunnerEngineTableLogic.groupSummary(health, runner: runner, now: now, timeZone: utc))
        XCTAssertEqual(summary.keptCount, 4)
        XCTAssertEqual(summary.readyCount, 2)
        XCTAssertEqual(summary.signedOutCount, 1)
        XCTAssertEqual(summary.uncheckedCount, 0)
        XCTAssertEqual(summary.availabilityLead, "2 of 4 accounts available")
        XCTAssertNil(summary.availabilityTail)
        // Signed-out account takes precedence in folded status badge
        XCTAssertEqual(summary.foldedStatus, .init(text: "1 signed out", tone: .warn))
        // Folded quota shows Next: <name> and single binding window
        if case .windows(let windows, let stale, let next) = summary.foldedQuota {
            XCTAssertEqual(windows.count, 1)
            XCTAssertNil(stale)
            XCTAssertNotNil(next)
        } else {
            XCTFail("Expected binding window in foldedQuota, got \(summary.foldedQuota)")
        }
    }

    func testRemovedDefaultFormsSingleAccountGroup() throws {
        let runner = try decodeRunner("""
        {"id":"r1","name":"box","status":"ONLINE","online":true,
         "lastHeartbeatAt":"2027-01-15T07:59:50Z",
         "engines":[
           {"engine":"claude","installed":true,"version":"2.1.353","auth":"yes",
            "removedDefault":{"home":"/home/me/.claude","auth":"yes"},
            "accounts":[{"id":"work","name":"Work","home":"/home/me/.orbit/claude-accounts/work","auth":"yes"}]}
         ]}
        """)
        let health = try XCTUnwrap(runner.engines?.first)
        XCTAssertEqual(RunnerEngineTableLogic.groupAccounts(health, runner: runner).map(\.id), ["work"])
        let summary = try XCTUnwrap(RunnerEngineTableLogic.groupSummary(health, runner: runner, now: now, timeZone: utc))
        XCTAssertEqual(summary.availabilityLead, "1 of 1 accounts available")
        XCTAssertEqual(summary.nextAccountID, "work")
        XCTAssertEqual(summary.foldedStatus, .init(text: "Signed in", tone: .ok))
    }

    func testAllUncheckedAccountsFoldedSummary() throws {
        let runner = try decodeRunner("""
        {"id":"r1","name":"box","status":"ONLINE","online":true,
         "lastHeartbeatAt":"2027-01-15T07:59:50Z",
         "engines":[
           {"engine":"claude","installed":true,"version":"2.1.353","auth":"unknown",
            "accounts":[
              {"id":"default","home":"/home/me/.claude","auth":"unknown"},
              {"id":"work","name":"Work","home":"/home/me/.orbit/claude-accounts/work","auth":"unknown"}
            ]}
         ]}
        """)
        let health = try XCTUnwrap(runner.engines?.first)
        let summary = try XCTUnwrap(RunnerEngineTableLogic.groupSummary(health, runner: runner, now: now, timeZone: utc))
        XCTAssertEqual(summary.availabilityLead, RunnerPageCopy.runnerEngineCouldntCheckAccounts(count: 2))
        XCTAssertNil(summary.availabilityTail)
        XCTAssertEqual(summary.foldedStatus, .init(text: RunnerPageCopy.runnerEngineAccountsUnchecked(count: 2), tone: .muted))
    }

    // MARK: - Add account & primary action gating

    func testAddAccountAndPrimaryActionMatchWeb() throws {
        let runner = try decodeRunner("""
        {"id":"r1","name":"box","status":"ONLINE","online":true,
         "lastHeartbeatAt":"2027-01-15T07:59:50Z",
         "capabilities":["antigravity-account-login/v1","kimi-account-login/v1"],
         "antigravity":{"installed":true,"version":"1.6.1","supported":true,"googleLogin":"available","envKeyAvailable":false},
         "engines":[
           {"engine":"claude","installed":true,"version":"2.1.353","auth":"yes"},
           {"engine":"antigravity","installed":true,"version":"1.6.1","auth":"no"},
           {"engine":"kimi","installed":false,"auth":"unknown"},
           {"engine":"opencode","installed":true,"version":"1.2.0","auth":"unknown","openCodeOrbitKeys":true},
           {"engine":"pi","installed":false,"auth":"unknown"}
         ]}
        """)
        let claude = try XCTUnwrap(runner.engines?.first { $0.engine == "claude" })
        let agy = RunnerEngineTableLogic.effectiveHealth(try XCTUnwrap(runner.engines?.first { $0.engine == "antigravity" }), runner: runner)
        let kimi = try XCTUnwrap(runner.engines?.first { $0.engine == "kimi" })
        let opencode = try XCTUnwrap(runner.engines?.first { $0.engine == "opencode" })
        let pi = try XCTUnwrap(runner.engines?.first { $0.engine == "pi" })

        // Signed-in Claude offers + Add account and no primary action
        XCTAssertTrue(RunnerEngineTableLogic.offersAddAccount(claude, runner: runner))
        XCTAssertNil(RunnerEngineTableLogic.primaryAction(claude, runner: runner, offline: false))

        // Signed-out Antigravity MUST NOT offer + Add account; offers primary Sign in
        XCTAssertFalse(RunnerEngineTableLogic.offersAddAccount(agy, runner: runner))
        XCTAssertEqual(RunnerEngineTableLogic.primaryAction(agy, runner: runner, offline: false), .signIn(label: "Sign in"))

        // Not-installed Kimi & Pi offer Install, never Add account
        XCTAssertFalse(RunnerEngineTableLogic.offersAddAccount(kimi, runner: runner))
        XCTAssertEqual(RunnerEngineTableLogic.primaryAction(kimi, runner: runner, offline: false), .install)
        XCTAssertEqual(RunnerEngineTableLogic.primaryAction(pi, runner: runner, offline: false), .install)
        XCTAssertEqual(RunnerEngineTableLogic.standaloneMeta(kimi, runner: runner), "Not installed — Orbit can install it here")

        // Installed OpenCode offers + Add key (never Add account), status "Uses API keys", quota "—"
        XCTAssertFalse(RunnerEngineTableLogic.offersAddAccount(opencode, runner: runner))
        XCTAssertEqual(RunnerEngineTableLogic.primaryAction(opencode, runner: runner, offline: false), .addKey)
        let oc = RunnerEngineTableLogic.standaloneStatusAndQuota(opencode, runner: runner, single: nil, now: now, timeZone: utc)
        XCTAssertEqual(oc.status, .init(text: RunnerPageCopy.RUNNER_ENGINE_USES_API_KEYS, tone: .muted))
        XCTAssertEqual(oc.quota, .dash)
    }

    func testQuotaMessagesForMissingSignedOutUnknownAndAvailable() throws {
        let runner = try decodeRunner("""
        {"id":"r1","name":"box","status":"ONLINE","online":true,
         "lastHeartbeatAt":"2027-01-15T07:59:50Z",
         "engines":[
           {"engine":"claude","installed":true,"version":"2.1.353","auth":"yes"},
           {"engine":"codex","installed":true,"version":"0.179.0","auth":"no"},
           {"engine":"kimi","installed":false,"auth":"unknown"},
           {"engine":"grok","installed":true,"version":"1.0.0","auth":"unknown"}
         ],
         "planUsage":{"provider":"claude",
           "sevenDay":{"utilization":33,"resetsAt":"2027-01-20T00:00:00Z"},
           "fetchedAt":"2027-01-15T07:00:00Z"}}
        """)
        let claude = try XCTUnwrap(runner.engines?.first { $0.engine == "claude" })
        let codex = try XCTUnwrap(runner.engines?.first { $0.engine == "codex" })
        let kimi = try XCTUnwrap(runner.engines?.first { $0.engine == "kimi" })
        let grok = try XCTUnwrap(runner.engines?.first { $0.engine == "grok" })

        let c = RunnerEngineTableLogic.standaloneStatusAndQuota(claude, runner: runner, single: nil, now: now, timeZone: utc)
        XCTAssertEqual(c.status, .init(text: "Available", tone: .ok))
        if case .windows(let rows, let stale, let next) = c.quota {
            XCTAssertEqual(rows.count, 1)
            XCTAssertNotNil(stale) // fetched 60m ago > 30m threshold
            XCTAssertNil(next)
        } else {
            XCTFail("Expected windows for claude")
        }

        let x = RunnerEngineTableLogic.standaloneStatusAndQuota(codex, runner: runner, single: nil, now: now, timeZone: utc)
        XCTAssertEqual(x.status, .init(text: "Signed out", tone: .warn))
        XCTAssertEqual(x.quota, .message("Sign in to see quota", next: nil))

        let k = RunnerEngineTableLogic.standaloneStatusAndQuota(kimi, runner: runner, single: nil, now: now, timeZone: utc)
        XCTAssertEqual(k.status, .init(text: "Not installed", tone: .muted))
        XCTAssertEqual(k.quota, .dash)

        let g = RunnerEngineTableLogic.standaloneStatusAndQuota(grok, runner: runner, single: nil, now: now, timeZone: utc)
        XCTAssertEqual(g.status, .init(text: RunnerPageCopy.RUNNER_ENGINE_COULDNT_CHECK, tone: .muted))
        XCTAssertEqual(g.quota, .message(RunnerPageCopy.RUNNER_ENGINE_NO_READING, next: nil))
    }

    func testSpentStatusAndDuplicateAccountsAndBeingRemoved() throws {
        let runner = try decodeRunner("""
        {"id":"r1","name":"box","status":"ONLINE","online":true,
         "lastHeartbeatAt":"2027-01-15T07:59:50Z",
         "accountRemove":{"engine":"claude","account":"dup","status":"pending"},
         "engines":[
           {"engine":"claude","installed":true,"version":"2.1.353","auth":"yes",
            "accounts":[
              {"id":"default","home":"/home/me/.claude","auth":"yes","fingerprintPrefix":"cxa1_1111"},
              {"id":"dup","name":"Duplicate","home":"/home/me/.orbit/claude-accounts/dup","auth":"yes","fingerprintPrefix":"cxa1_1111"}
            ]}
         ],
         "planUsage":{"provider":"claude",
           "fiveHour":{"utilization":100,"resetsAt":"2027-01-15T10:00:00Z"},
           "fetchedAt":"2027-01-15T07:55:00Z"}}
        """)
        let health = try XCTUnwrap(runner.engines?.first)
        let accounts = RunnerEngineTableLogic.groupAccounts(health, runner: runner)
        XCTAssertEqual(RunnerEngineTableLogic.duplicateAccountNames(accounts), ["dup": "Default"])
        XCTAssertTrue(RunnerEngineTableLogic.beingRemoved(runner, engine: "claude", account: "dup"))
        XCTAssertFalse(RunnerEngineTableLogic.beingRemoved(runner, engine: "claude", account: "default"))

        let lines = RunnerEngineTableLogic.groupLines(health, runner: runner)
        let def = RunnerEngineTableLogic.accountStatusAndQuota(lines[0], health: health, runner: runner, now: now, timeZone: utc)
        XCTAssertEqual(def.status.tone, .warn)
        XCTAssertTrue(def.status.text.hasPrefix("Spent · resets "))

        let dup = RunnerEngineTableLogic.accountStatusAndQuota(lines[1], health: health, runner: runner, now: now, timeZone: utc)
        XCTAssertEqual(dup.status, .init(text: "Removing…", tone: .info))

        // Summary excludes account being removed from keptCount
        let summary = try XCTUnwrap(RunnerEngineTableLogic.groupSummary(health, runner: runner, now: now, timeZone: utc))
        XCTAssertEqual(summary.keptCount, 1)
        XCTAssertEqual(summary.readyCount, 0)
        XCTAssertEqual(summary.availabilityLead, "0 of 1 accounts available")
    }

    func testBrokenUpdateNoteAndInstallRelayStates() throws {
        let runner = try decodeRunner("""
        {"id":"r1","name":"box","status":"ONLINE","online":true,
         "lastHeartbeatAt":"2027-01-15T07:59:50Z",
         "install":{"status":"installing","engine":"kimi","command":"curl ..."},
         "engines":[
           {"engine":"claude","installed":true,"version":"2.1.353","auth":"yes",
            "update":{"status":"failed","broken":true,"at":"2027-01-15T07:50:00Z"}},
           {"engine":"kimi","installed":false,"auth":"unknown"}
         ]}
        """)
        let claude = try XCTUnwrap(runner.engines?.first { $0.engine == "claude" })
        let kimi = try XCTUnwrap(runner.engines?.first { $0.engine == "kimi" })

        let note = RunnerEngineTableLogic.updateNote(claude, runner: runner, now: now)
        XCTAssertEqual(note?.tone, .warn)
        XCTAssertEqual(note?.text, "doesn't start since its last update")

        let k = RunnerEngineTableLogic.standaloneStatusAndQuota(kimi, runner: runner, single: nil, now: now, timeZone: utc)
        XCTAssertEqual(k.status, .init(text: "Installing…", tone: .info))
        XCTAssertEqual(k.quota, .dash)
        XCTAssertEqual(RunnerEngineTableLogic.primaryAction(kimi, runner: runner, offline: false), .cancelInstall)
        XCTAssertEqual(RunnerEngineTableLogic.standaloneMeta(kimi, runner: runner), "Not installed yet")
    }
}
