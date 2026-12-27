import Foundation
import XCTest
@testable import OrbitKit

/// What the runner list and a runner's pages build out of the rule and the words: the head's status
/// line, a row's slots, an engine's version and sign-in state, each account's own quota, times in the
/// reader's zone — held to the mocks' own lines, on the 09-29 machines they were drawn from (wikova
/// online and busy, the Mac mini offline for two weeks).
final class RunnerPageFormatTests: XCTestCase {

    /// 2026-09-29 00:15 UTC, the moment runnerAttention.cases.json's real runners were read.
    private let now = Date(timeIntervalSince1970: 1_790_640_900)
    /// The owner's time zone — the one the mocks' times are written in.
    private let shanghai = TimeZone(identifier: "Asia/Shanghai")!
    private let utc = TimeZone(identifier: "UTC")!

    private static let wikovaJSON = """
    {"id":"0199a0c4-7a1e-7c3e-9d4f-2a6b8c0d1e2f","name":"wikova","displayName":null,
     "hostname":"vmi3129740","status":"ONLINE","online":true,"version":"0.1.197",
     "lastHeartbeatAt":"2026-09-29T00:14:52Z","enrolledAt":"2026-06-18T02:00:00Z",
     "maxConcurrent":12,"activeSessions":4,"runsAsRoot":true,"minFreeDiskMb":null,
     "reposRoot":"/root/orbit-repos",
     "engines":[
       {"engine":"opencode","installed":true,"version":"1.18.33","auth":"yes"},
       {"engine":"claude","installed":true,"version":"2.1.284 (Claude Code)","auth":"yes",
        "update":{"status":"checked","at":"2026-09-29T00:08:00Z","okAt":"2026-09-29T00:08:00Z",
                  "latest":"2.1.284"}},
       {"engine":"codex","installed":true,"version":"codex-cli 0.158.0","auth":"yes",
        "accounts":[{"id":"default","home":"/root/.codex","auth":"yes"},
                    {"id":"1fda3f43","name":"Work","home":"/root/.orbit/codex-accounts/1fda3f43",
                     "auth":"yes"}]},
       {"engine":"kimi","installed":true,"version":"2.1.1","auth":"yes"}
     ],
     "planUsage":{"provider":"claude",
                  "fiveHour":{"utilization":14,"resetsAt":"2026-09-29T02:59:59Z"},
                  "sevenDay":{"utilization":98,"resetsAt":"2026-10-02T03:59:59Z"},
                  "codex":{"provider":"codex",
                           "primary":{"utilization":20,"windowDurationMins":300},
                           "accounts":{"1fda3f43":{"provider":"codex",
                                                   "primary":{"utilization":91,"windowDurationMins":300}}}}}}
    """

    /// HPC, 2026-10-07 — a machine whose heartbeat carried one provider alone, so Claude comes flat:
    /// every added account's own snapshot sits at the payload's top level, beside Default's windows
    /// (web `planUsageSnapshotForProvider` returns that object as it stands).
    private static let hpcJSON = """
    {"id":"0199a0c4-7a1e-7c3e-9d4f-2a6b8c0d1e31","name":"workstation-gpu","displayName":"HPC",
     "hostname":"workstation","status":"ONLINE","online":true,"version":"0.1.219",
     "lastHeartbeatAt":"2026-10-07T05:50:00Z","enrolledAt":"2026-06-18T02:00:00Z",
     "maxConcurrent":16,"activeSessions":7,"runsAsRoot":true,"minFreeDiskMb":null,
     "engines":[
       {"engine":"claude","installed":true,"version":"2.1.292 (Claude Code)","auth":"yes",
        "accounts":[{"id":"default","name":"jianghailong.wikova@gmail.com","home":"/root/.claude","auth":"yes"},
                    {"id":"1e84046c","name":"jianghailong.rd@gmail.com",
                     "home":"/root/.orbit/claude-accounts/1e84046c","auth":"yes"},
                    {"id":"44bf2acd","name":"jianghailong.orbit@gmail.com",
                     "home":"/root/.orbit/claude-accounts/44bf2acd","auth":"yes"}]}
     ],
     "planUsage":{"provider":"claude",
                  "fiveHour":{"utilization":84,"resetsAt":"2026-10-06T22:50:00.392895+00:00"},
                  "sevenDay":{"utilization":77,"resetsAt":"2026-10-09T04:00:00.392921+00:00"},
                  "accounts":{"1e84046c":{"provider":"claude",
                                          "fiveHour":{"utilization":0,"resetsAt":"2026-10-07T03:09:59.561135+00:00"},
                                          "sevenDay":{"utilization":41,"resetsAt":"2026-10-12T10:59:59.561155+00:00"}},
                              "44bf2acd":{"provider":"claude",
                                          "fiveHour":{"utilization":0},
                                          "sevenDay":{"utilization":0,"resetsAt":"2026-10-13T22:00:00+00:00"}}},
                  "fetchedAt":"2026-10-06T22:18:26Z"}}
    """

    private static let macMiniJSON = """
    {"id":"0199a0c4-7a1e-7c3e-9d4f-2a6b8c0d1e30","name":"longdeMac-mini.local","displayName":null,
     "hostname":"longdeMac-mini.local","status":"OFFLINE","online":false,"version":"0.1.155",
     "lastHeartbeatAt":"2026-09-14T14:25:09Z","enrolledAt":"2025-11-02T10:00:00Z",
     "maxConcurrent":16,"activeSessions":0,"runsAsRoot":false,"minFreeDiskMb":null,
     "engines":[
       {"engine":"claude","installed":true,"version":"2.1.266 (Claude Code)","auth":"no",
        "update":{"status":"failed","at":"2026-09-13T16:54:10Z","okAt":"2026-09-09T14:38:06Z",
                  "latest":"2.1.270","behindSince":"2026-09-10T14:37:56Z"}},
       {"engine":"codex","installed":false,"auth":"unknown"}
     ],
     "planUsage":null}
    """

    private static let wikovaWorkspacesJSON = """
    [
      {"id":"0199b111-0000-7000-8000-000000000001","name":"orbit","lastProvider":"anthropic-2",
       "runnerId":"0199a0c4-7a1e-7c3e-9d4f-2a6b8c0d1e2f","workDir":"/root/orbit","enableWorktree":true,
       "workDirFreeBytes":"10087419904","workDirTotalBytes":"211157901312"},
      {"id":"0199b111-0000-7000-8000-000000000002","name":"wikova-develop","lastProvider":"claude",
       "runnerId":"0199a0c4-7a1e-7c3e-9d4f-2a6b8c0d1e2f","workDir":"~/wikova-develop",
       "enableWorktree":true,"workDirFreeBytes":"10087419904","workDirTotalBytes":"211157901312"},
      {"id":"0199b111-0000-7000-8000-000000000003","name":"wikova-prod","lastProvider":"deepseek",
       "runnerId":"0199a0c4-7a1e-7c3e-9d4f-2a6b8c0d1e2f","workDir":"~/wikova","enableWorktree":false,
       "workDirFreeBytes":"10087419904","workDirTotalBytes":"211157901312"}
    ]
    """

    private func runner(_ json: String) throws -> Runner {
        try JSONDecoder().decode(Runner.self, from: Data(json.utf8))
    }

    /// The same machine with some of its row replaced, as another moment would report it.
    private func runner(_ json: String, _ changes: [String: Any]) throws -> Runner {
        var object = try XCTUnwrap(try JSONSerialization.jsonObject(with: Data(json.utf8)) as? [String: Any])
        for (key, value) in changes { object[key] = value }
        return try JSONDecoder().decode(Runner.self, from: JSONSerialization.data(withJSONObject: object))
    }

    private func wikova() throws -> Runner { try runner(Self.wikovaJSON) }
    private func macMini() throws -> Runner { try runner(Self.macMiniJSON) }

    private func workspaces() throws -> [Agent] {
        try JSONDecoder().decode([Agent].self, from: Data(Self.wikovaWorkspacesJSON.utf8))
    }

    private func engine(_ runner: Runner, _ name: String) throws -> RunnerEngineHealth {
        try XCTUnwrap(runner.engines?.first { $0.engine == name }, "no \(name) on \(runner.name)")
    }

    // MARK: the list row and the page head

    func testManagedFirstKeepsTheOtherMachinesInTheirSavedOrder() throws {
        let first = try macMini()
        let second = try wikova()
        let managed = try runner(Self.hpcJSON, ["managed": true])
        XCTAssertEqual(RunnerPageFormat.managedFirst([first, managed, second], managedRunnerID: nil),
                       [managed, first, second])
    }

    func testManagedFirstUsesTheStatusIDOnOlderServers() throws {
        let first = try macMini()
        let managed = try wikova()
        XCTAssertEqual(RunnerPageFormat.managedFirst([first, managed], managedRunnerID: managed.id),
                       [managed, first])
    }

    func testManagedFirstKeepsTheSavedOrderWithoutAManagedRunner() throws {
        let runners = [try macMini(), try runner(Self.wikovaJSON, ["name": "orbit-cloud"])]
        XCTAssertEqual(RunnerPageFormat.managedFirst(runners, managedRunnerID: nil), runners)
    }

    func testOSReadsTheReportedCapabilityAndNothingWithoutOne() throws {
        XCTAssertEqual(RunnerPageFormat.os(try runner(Self.wikovaJSON, ["capabilities": ["session-worktree-ops-v1", "os:linux"]])), "linux")
        XCTAssertEqual(RunnerPageFormat.os(try runner(Self.macMiniJSON, ["capabilities": ["os:darwin"]])), "darwin")
        XCTAssertNil(RunnerPageFormat.os(try runner(Self.wikovaJSON, ["capabilities": ["provider:dsh"]])))
        XCTAssertNil(RunnerPageFormat.os(try runner(Self.wikovaJSON, ["capabilities": NSNull()])))
    }

    func testTheHeadAndTheRowSayWhereTheMachineStands() throws {
        let wikova = try wikova()
        XCTAssertEqual(RunnerPageFormat.presence(wikova, now: now), .online)
        XCTAssertEqual(RunnerPageFormat.statusWord(wikova, now: now), "Online")
        XCTAssertEqual(RunnerPageFormat.statusLine(wikova, now: now, timeZone: shanghai), "Online · 4 of 12 running")
        XCTAssertEqual(RunnerPageFormat.hostLine(wikova), "vmi3129740 · v0.1.197")
        let slots = try XCTUnwrap(RunnerPageFormat.slots(wikova, now: now))
        XCTAssertEqual(slots.text, "4/12")
        XCTAssertEqual(slots.fraction, 4.0 / 12.0, accuracy: 0.0001)
        XCTAssertFalse(slots.full)

        let mini = try macMini()
        XCTAssertEqual(RunnerPageFormat.presence(mini, now: now), .offline)
        XCTAssertEqual(RunnerPageFormat.statusWord(mini, now: now), "Offline")
        XCTAssertEqual(RunnerPageFormat.statusLine(mini, now: now, timeZone: shanghai),
                       "Offline · last seen Sep 14, 10:25 PM")
        XCTAssertNil(RunnerPageFormat.slots(mini, now: now), "offline, the count is stale: Max Concurrent shows no use")
        XCTAssertEqual(RunnerPageFormat.hostLine(mini), "v0.1.155",
                       "a hostname that is the name shown is left out")
        XCTAssertNil(RunnerPageFormat.slots(mini, now: now), "an offline machine draws no count and no bar")

        let neverSeen = try runner(Self.macMiniJSON, ["lastHeartbeatAt": NSNull()])
        XCTAssertEqual(RunnerPageFormat.statusLine(neverSeen, now: now), "Offline")
    }

    func testMaxConcurrentStopsAtTheCeilingTheServerSends() throws {
        // Orbit Cloud's memory ceiling (GET /runners maxConcurrentCeiling): the sheet's + stops there.
        XCTAssertEqual(RunnerPageFormat.maxConcurrentRange(ceiling: 4), 1...4)
        XCTAssertEqual(RunnerPageFormat.maxConcurrentRange(ceiling: nil), 1...64, "a runner somebody runs themselves")
        XCTAssertEqual(RunnerPageFormat.maxConcurrentRange(ceiling: 0), 1...64, "a nonsense ceiling is ignored")
        let runner = try JSONDecoder().decode(Runner.self, from: Data(#"{"id":"r","name":"Orbit Cloud","managed":true,"maxConcurrent":4,"maxConcurrentCeiling":4}"#.utf8))
        XCTAssertEqual(runner.maxConcurrentCeiling, 4)
    }

    func testMaxConcurrentSheetCopyAndWarning() {
        XCTAssertEqual(RunnerPageFormat.maxConcurrentUnit(count: 1), "session at once")
        XCTAssertEqual(RunnerPageFormat.maxConcurrentUnit(count: 4), "sessions at once")

        XCTAssertEqual(RunnerPageFormat.maxConcurrentCaption(count: 1, active: 2), "session at once · 2 running")
        XCTAssertEqual(RunnerPageFormat.maxConcurrentCaption(count: 4, active: 2), "sessions at once · 2 running")
        XCTAssertEqual(RunnerPageFormat.maxConcurrentCaption(count: 4, active: 2, queued: 0), "sessions at once · 2 running")
        XCTAssertEqual(RunnerPageFormat.maxConcurrentCaption(count: 4, active: 2, queued: 4),
                       "sessions at once · 2 running · 4 queued")
        XCTAssertEqual(RunnerPageFormat.maxConcurrentCaption(count: 1, active: nil, queued: 4), "session at once")
        XCTAssertEqual(RunnerPageFormat.maxConcurrentCaption(count: 1, active: nil), "session at once")
        XCTAssertEqual(RunnerPageFormat.maxConcurrentCaption(count: 16, active: nil), "sessions at once")

        XCTAssertEqual(RunnerPageFormat.maxConcurrentNote(limit: 1, active: 2),
                       "The 2 running now carry on; new ones wait until fewer than 1 are running.")
        XCTAssertNil(RunnerPageFormat.maxConcurrentNote(limit: 2, active: 2))
        XCTAssertNil(RunnerPageFormat.maxConcurrentNote(limit: 4, active: 2))
        XCTAssertNil(RunnerPageFormat.maxConcurrentNote(limit: 1, active: nil))
    }

    func testQueuedSlotsHoldNoteAndLandingJobsFormatting() throws {
        let held = try runner(Self.wikovaJSON, [
            "maxConcurrent": 8,
            "activeSessions": 2,
            "queuedSessions": 10,
            "queuedHoldReason": "disk_below_floor",
            "integrationJobs": ["running": 1, "queued": 2, "maxConcurrent": 2],
        ])
        let heldSlots = try XCTUnwrap(RunnerPageFormat.slots(held, now: now))
        XCTAssertEqual(heldSlots.queued, 10)
        XCTAssertEqual(heldSlots.fraction, 0.25, accuracy: 0.0001)
        XCTAssertEqual(heldSlots.queuedFraction, 0.75, accuracy: 0.0001, "clamped to remaining 1 - fraction")
        XCTAssertEqual(heldSlots.runningOfText, "2 of 8 running · 10 queued")
        XCTAssertEqual(heldSlots.holdNote, "Waiting for disk space — below Keep Free.")

        // When active >= max, holdNote is suppressed even if queued > 0.
        let full = try runner(Self.wikovaJSON, [
            "maxConcurrent": 8,
            "activeSessions": 8,
            "queuedSessions": 3,
            "queuedHoldReason": "runner_at_capacity",
        ])
        let fullSlots = try XCTUnwrap(RunnerPageFormat.slots(full, now: now))
        XCTAssertEqual(fullSlots.queuedFraction, 0, accuracy: 0.0001)
        XCTAssertNil(fullSlots.holdNote)

        // LandingJobs: shown when online and running + queued > 0.
        let jobs = try XCTUnwrap(RunnerPageFormat.landingJobs(held, now: now))
        XCTAssertEqual(jobs.text, "1 of 2 running · 2 queued")
        XCTAssertEqual(jobs.fraction, 0.5, accuracy: 0.0001)
        XCTAssertEqual(jobs.queuedFraction, 0.5, accuracy: 0.0001)
        XCTAssertFalse(jobs.full)

        let fullJobs = try runner(Self.wikovaJSON, ["integrationJobs": ["running": 2, "queued": 2, "maxConcurrent": 2]])
        let fj = try XCTUnwrap(RunnerPageFormat.landingJobs(fullJobs, now: now))
        XCTAssertTrue(fj.full)
        XCTAssertEqual(fj.fraction, 1.0, accuracy: 0.0001)
        XCTAssertEqual(fj.queuedFraction, 0.0, accuracy: 0.0001)

        // Hidden at 0/0 or offline.
        let idleJobs = try runner(Self.wikovaJSON, ["integrationJobs": ["running": 0, "queued": 0, "maxConcurrent": 2]])
        XCTAssertNil(RunnerPageFormat.landingJobs(idleJobs, now: now))
        let offline = try runner(Self.macMiniJSON, ["integrationJobs": ["running": 1, "queued": 1, "maxConcurrent": 2]])
        XCTAssertNil(RunnerPageFormat.landingJobs(offline, now: now))
    }

    func testTheLocationIsTheCountryItsIPIsIn() throws {
        XCTAssertNil(RunnerPageFormat.location(try wikova()), "no check has decided: nothing is shown")
        let japan: [String: Any] = ["verdict": "allowed", "country": "JP", "regionCode": NSNull(), "name": "Japan",
                                    "viaProxy": false, "checkedAt": "2026-09-28T11:57:00Z"]
        XCTAssertEqual(RunnerPageFormat.location(try runner(Self.wikovaJSON, ["region": japan])), "📍 Japan")
        var proxied = japan
        proxied["viaProxy"] = true
        XCTAssertEqual(RunnerPageFormat.location(try runner(Self.wikovaJSON, ["region": proxied])),
                       "📍 Japan (via proxy)")
    }

    func testDrainingAndAFullMachine() throws {
        // A machine that drains is online, its dot green, as the web's card draws it.
        let draining = try runner(Self.wikovaJSON, ["status": "DRAINING"])
        XCTAssertEqual(RunnerPageFormat.presence(draining, now: now), .online)

        let full = try runner(Self.wikovaJSON, ["activeSessions": 12])
        XCTAssertEqual(RunnerPageFormat.slots(full, now: now)?.full, true)
        XCTAssertEqual(RunnerPageFormat.slots(full, now: now)?.fraction, 1)

        let noLimit = try runner(Self.wikovaJSON, ["maxConcurrent": 0])
        XCTAssertNil(RunnerPageFormat.slots(noLimit, now: now))
        XCTAssertEqual(RunnerPageFormat.statusLine(noLimit, now: now), "Online")
    }

    func testTheShownNameIsTheAliasAndTheHostnameShowsBesideIt() throws {
        let renamed = try runner(Self.macMiniJSON, ["displayName": "Mac mini"])
        XCTAssertEqual(RunnerPageFormat.displayName(renamed), "Mac mini")
        XCTAssertEqual(RunnerPageFormat.hostLine(renamed), "longdeMac-mini.local · v0.1.155")
        let blankAlias = try runner(Self.macMiniJSON, ["displayName": "  "])
        XCTAssertEqual(RunnerPageFormat.displayName(blankAlias), "longdeMac-mini.local")
    }

    func testTheListLineTakesTheMostSevereItemsColour() throws {
        let wikova = try wikova()
        let items = RunnerAttention.runnerAttention(runner: wikova, workspaces: try workspaces(),
                                                    nowMs: RunnerPageFormat.nowMs(now), latestVersion: "0.1.197")
        XCTAssertEqual(items.map(\.kind), [.quotaNearLimit, .diskLow])
        XCTAssertEqual(RunnerPageFormat.listTone(items), .warn)

        let mini = try macMini()
        let offline = RunnerAttention.runnerAttention(runner: mini, workspaces: [],
                                                      nowMs: RunnerPageFormat.nowMs(now), latestVersion: "0.1.197")
        XCTAssertNil(RunnerPageFormat.listTone(offline), "an offline row has no third line to colour")
    }

    /// machines-list-quiet-attention: red only for a machine nothing can run on; an engine signed out
    /// beside others that still run is amber in the list.
    func testTheListLineIsRedOnlyWhenNothingCanRun() throws {
        let nowMs = RunnerPageFormat.nowMs(now)
        let claudeOut = try runner(Self.wikovaJSON, ["planUsage": NSNull(), "engines": [
            ["engine": "claude", "installed": true, "auth": "no"],
            ["engine": "kimi", "installed": true, "auth": "yes"]]])
        let some = RunnerAttention.runnerAttention(runner: claudeOut, workspaces: try workspaces(), nowMs: nowMs, latestVersion: "0.1.197")
        XCTAssertEqual(some.first?.kind, .engineSignedOut)
        XCTAssertEqual(some.first?.tone, .bad, "the machine's own page keeps it red")
        XCTAssertEqual(RunnerPageFormat.listTone(some), .warn)

        let allOut = try runner(Self.wikovaJSON, ["planUsage": NSNull(), "engines": [
            ["engine": "claude", "installed": true, "auth": "no"],
            ["engine": "kimi", "installed": true, "auth": "no"]]])
        let none = RunnerAttention.runnerAttention(runner: allOut, workspaces: [], nowMs: nowMs, latestVersion: "0.1.197")
        XCTAssertTrue(none.contains { $0.kind == .noCliSignedIn })
        XCTAssertEqual(RunnerPageFormat.listTone(none), .bad)
    }

    /// machines-list-quiet-attention, A: the first thing in place of the engines' summary, "+1" for the rest.
    func testTheAttentionTakesTheSummarysPlaceOnTheSecondLine() throws {
        let wikova = try wikova()
        let items = RunnerAttention.runnerAttention(runner: wikova, workspaces: try workspaces(),
                                                    nowMs: RunnerPageFormat.nowMs(now), latestVersion: "0.1.197")
        let line = try XCTUnwrap(MachinesAndModels.attentionLine(wikova, items: items))
        XCTAssertEqual(line.lead, "4 / 12 running · ")
        XCTAssertEqual(line.attention, items[0].short)
        XCTAssertEqual(line.more, "+1")
        XCTAssertNil(MachinesAndModels.attentionLine(wikova, items: []))
        XCTAssertNil(MachinesAndModels.attentionLine(wikova, items: Array(items.prefix(1)))?.more)

        let mini = try macMini()
        let offline = RunnerAttention.runnerAttention(runner: mini, workspaces: [],
                                                      nowMs: RunnerPageFormat.nowMs(now), latestVersion: "0.1.197")
        XCTAssertNil(MachinesAndModels.attentionLine(mini, items: offline), "an offline row keeps its summary")
    }

    // MARK: Needs Attention

    func testANearlySpentQuotaSaysWhenItResetsInTheReadersZone() throws {
        let items = RunnerAttention.runnerAttention(runner: try wikova(), workspaces: try workspaces(),
                                                    nowMs: RunnerPageFormat.nowMs(now), latestVersion: "0.1.197")
        let quota = try XCTUnwrap(items.first { $0.kind == .quotaNearLimit })
        XCTAssertEqual(quota.title, "Claude weekly limit at 98%")
        XCTAssertEqual(RunnerPageFormat.attentionDetail(quota, now: now, timeZone: shanghai),
                       "Resets Fri, Oct 2 at 11:59 AM. wikova-develop runs on this machine’s Claude login — "
                           + "its sessions pause if the limit runs out.")
        XCTAssertEqual(RunnerPageFormat.attentionNames(quota), ["wikova-develop"])

        let disk = try XCTUnwrap(items.first { $0.kind == .diskLow })
        XCTAssertEqual(RunnerPageFormat.attentionDetail(disk, now: now), disk.detail,
                       "only the quota item leads with a time")
        XCTAssertEqual(RunnerPageFormat.attentionNames(disk), [])
    }

    func testTheUpgradeCommandIsSetApartInItsSentence() throws {
        let items = RunnerAttention.runnerAttention(runner: try macMini(), workspaces: [],
                                                    nowMs: RunnerPageFormat.nowMs(now), latestVersion: "0.1.197")
        XCTAssertEqual(items.map(\.kind), [.offline, .cannotSelfUpdate])
        XCTAssertEqual(RunnerPageFormat.attentionCode(items[1]), ["sudo orbit upgrade"])
        XCTAssertEqual(RunnerPageFormat.attentionCode(items[0]), [])
    }

    // MARK: Capacity

    func testTheDiskIsReadInGBAndTurnsAmberWhenTight() throws {
        let disk = try XCTUnwrap(RunnerAttention.runnerDisk(try workspaces()))
        XCTAssertEqual(RunnerPageFormat.diskUsedLine(disk), "187 of 197 GB used")
        XCTAssertTrue(RunnerPageFormat.diskIsTight(disk, minFreeDiskMb: nil), "95% used")

        let roomy = RunnerDisk(freeBytes: 15 * 1_073_741_824, totalBytes: 30 * 1_073_741_824, usedPercent: 50)
        XCTAssertFalse(RunnerPageFormat.diskIsTight(roomy, minFreeDiskMb: nil))
        XCTAssertFalse(RunnerPageFormat.diskIsTight(roomy, minFreeDiskMb: 10_240))
        XCTAssertTrue(RunnerPageFormat.diskIsTight(roomy, minFreeDiskMb: 20_480), "under the 20 GB it keeps free")
        XCTAssertFalse(RunnerPageFormat.diskIsTight(roomy, minFreeDiskMb: 0), "a zero reserve is none")
    }

    func testKeepFreeOffersItsTiersAndShowsAValueSetElsewhereAsItIs() {
        XCTAssertEqual(RunnerPageFormat.keepFreeChoices(nil).map(\.label), ["Off", "10 GB", "20 GB", "50 GB"])
        XCTAssertEqual(RunnerPageFormat.keepFreeChoices(20_480).map(\.label), ["Off", "10 GB", "20 GB", "50 GB"])
        let odd = RunnerPageFormat.keepFreeChoices(30_000)
        XCTAssertEqual(odd.map(\.label), ["Off", "10 GB", "20 GB", "50 GB", "29 GB"])
        XCTAssertEqual(odd.last?.mb, 30_000)
        XCTAssertNil(RunnerPageFormat.keepFreeValue(0))
        XCTAssertNil(RunnerPageFormat.keepFreeValue(nil))
        XCTAssertEqual(RunnerPageFormat.keepFreeValue(51_200), 51_200)
    }

    // MARK: Engines

    func testEnginesAreListedInThePagesOrder() throws {
        XCTAssertEqual(RunnerPageFormat.engines(try wikova()).map(\.engine), ["claude", "codex", "kimi", "opencode", "antigravity"])
        let extra = try runner(Self.macMiniJSON, ["engines": [["engine": "gemini", "installed": true],
                                                             ["engine": "codex", "installed": false]]])
        XCTAssertEqual(RunnerPageFormat.engines(extra).map(\.engine), ["codex", "antigravity", "gemini"],
                       "an engine the page doesn't know yet comes after the ones it does")
        XCTAssertEqual(RunnerPageFormat.engineName("claude"), "Claude Code")
        XCTAssertEqual(RunnerPageFormat.engineName("kimi"), "Kimi Code")
        XCTAssertEqual(RunnerPageFormat.engineName("opencode"), "OpenCode")
        XCTAssertEqual(RunnerPageFormat.engineName("antigravity"), "Antigravity CLI")
        XCTAssertEqual(RunnerPageFormat.engineName("gemini"), "gemini")
        let agy = try runner(Self.macMiniJSON, ["engines": [["engine": "gemini", "installed": true],
                                                           ["engine": "antigravity", "installed": true],
                                                           ["engine": "opencode", "installed": true],
                                                           ["engine": "claude", "installed": true]]])
        XCTAssertEqual(RunnerPageFormat.engines(agy).map(\.engine), ["claude", "opencode", "antigravity", "gemini"],
                       "Antigravity is a known engine, listed after OpenCode")
    }

    func testAnEnginesVersionLosesWhatItsCLIPrintedAroundIt() {
        XCTAssertEqual(RunnerPageFormat.engineVersion("2.1.284 (Claude Code)"), "2.1.284")
        XCTAssertEqual(RunnerPageFormat.engineVersion("codex-cli 0.158.0"), "0.158.0")
        XCTAssertEqual(RunnerPageFormat.engineVersion("2.1.1"), "2.1.1")
        XCTAssertEqual(RunnerPageFormat.engineVersion("v1.18.33"), "1.18.33")
        XCTAssertEqual(RunnerPageFormat.engineVersion("nightly-build"), "nightly-build", "nothing to take out")
        XCTAssertNil(RunnerPageFormat.engineVersion("  "))
        XCTAssertNil(RunnerPageFormat.engineVersion(nil))
    }

    func testEachEngineSaysWhereItsSignInsStand() throws {
        let wikova = try wikova()
        XCTAssertEqual(RunnerPageFormat.engineStatus(try engine(wikova, "claude")),
                       RunnerPageFormat.Status(text: "Signed in", tone: .ok))
        XCTAssertEqual(RunnerPageFormat.engineStatus(try engine(wikova, "codex")),
                       RunnerPageFormat.Status(text: "2 accounts signed in", tone: .ok))
        XCTAssertEqual(RunnerPageFormat.engineStatus(try engine(wikova, "opencode")),
                       RunnerPageFormat.Status(text: "Signed in", tone: .ok),
                       "OpenCode with local credentials says Signed in")

        let mini = try macMini()
        XCTAssertEqual(RunnerPageFormat.engineStatus(try engine(mini, "claude")),
                       RunnerPageFormat.Status(text: "Signed out", tone: .warn))
        XCTAssertEqual(RunnerPageFormat.engineStatus(try engine(mini, "codex")),
                       RunnerPageFormat.Status(text: "Not installed", tone: .muted))
        XCTAssertTrue(RunnerPageFormat.needsSignIn(try engine(mini, "claude")))
        XCTAssertFalse(RunnerPageFormat.needsSignIn(try engine(mini, "codex")))
        XCTAssertFalse(RunnerPageFormat.needsSignIn(try engine(wikova, "claude")))

        let oneOut = RunnerEngineHealth(engine: "codex", installed: true, auth: "yes",
                                        accounts: [RunnerEngineAccount(id: "default", auth: "yes"),
                                                   RunnerEngineAccount(id: "a1", name: "Work", auth: "no")])
        XCTAssertEqual(RunnerPageFormat.engineStatus(oneOut)?.text, "Signed out",
                       "one account signed out is the engine's to say")
        XCTAssertTrue(RunnerPageFormat.needsSignIn(oneOut))
        let unsure = RunnerEngineHealth(engine: "kimi", installed: true, auth: "unknown")
        XCTAssertEqual(RunnerPageFormat.engineStatus(unsure),
                       RunnerPageFormat.Status(text: "Couldn’t check", tone: .muted),
                       "a CLI that wouldn't say is a failed check, not a sign-out")
        let partly = RunnerEngineHealth(engine: "claude", installed: true, auth: "yes",
                                        accounts: [RunnerEngineAccount(id: "default", auth: "yes"),
                                                   RunnerEngineAccount(id: "a1", name: "Work", auth: "unknown")])
        XCTAssertEqual(RunnerPageFormat.engineStatus(partly)?.text, "1 couldn’t be checked")
        let unchecked = RunnerEngineHealth(engine: "claude", installed: true, auth: "unknown",
                                           accounts: [RunnerEngineAccount(id: "default", auth: "unknown"),
                                                      RunnerEngineAccount(id: "a1", name: "Work", auth: "unknown")])
        XCTAssertEqual(RunnerPageFormat.engineStatus(unchecked)?.text, "couldn’t check 2 accounts")
        XCTAssertFalse(RunnerPageFormat.needsSignIn(unchecked), "an unanswered check is not a sign-out")

        // Antigravity reports its own sign-in state; a missing CLI still takes precedence.
        let agy = RunnerEngineHealth(engine: "antigravity", installed: true, auth: "no")
        XCTAssertEqual(RunnerPageFormat.loginEngine("antigravity"), .antigravity)
        XCTAssertEqual(RunnerPageFormat.engineStatus(agy)?.text, "Signed out")
        XCTAssertTrue(RunnerPageFormat.needsSignIn(agy))
        XCTAssertEqual(RunnerPageFormat.engineStatus(RunnerEngineHealth(engine: "antigravity", installed: false,
                                                                        auth: "unknown")),
                       RunnerPageFormat.Status(text: "Not installed", tone: .muted))
    }

    /// A check that got no answer says so under the row — a failed check, not a sign-out — and only
    /// where Orbit has a sign-in to have checked.
    func testAnUnansweredSignInCheckSaysSoAndOnlyWhereThereIsOneToCheck() {
        let mixed = RunnerEngineHealth(engine: "claude", installed: true, auth: "unknown",
                                       accounts: [RunnerEngineAccount(id: "default", auth: "unknown"),
                                                  RunnerEngineAccount(id: "a1", name: "Work", auth: "yes")])
        XCTAssertEqual(RunnerPageFormat.couldntCheckNote(mixed, engine: "claude"),
                       "The runner didn’t answer the sign-in check this time. It tries again every 5 minutes; sessions can still start.")
        XCTAssertNil(RunnerPageFormat.couldntCheckNote(mixed, engine: "opencode"),
                     "OpenCode has no sign-in of Orbit's to have failed")
        XCTAssertNil(RunnerPageFormat.couldntCheckNote(RunnerEngineHealth(engine: "claude", installed: false,
                                                                          auth: "unknown"), engine: "claude"),
                     "a CLI that isn't installed has nothing to check")
        XCTAssertNil(RunnerPageFormat.couldntCheckNote(RunnerEngineHealth(engine: "claude", installed: true, auth: "yes",
                                                                          accounts: [RunnerEngineAccount(id: "default", auth: "yes")]),
                                                       engine: "claude"))
    }

    /// A Claude account whose Mac would not open its login Keychain: the reason and the fix under its own
    /// row (board claude-keychain-unreadable ②), and the generic note only for an account it doesn't explain.
    func testAKeychainTheRunnerCouldNotOpenIsSaidOnItsOwnRow() {
        let keychain = "The runner couldn’t open this Mac’s login Keychain, where Claude Code keeps this sign-in. Log in at the Mac’s screen to unlock it. The runner checks again every 5 minutes."
        let alone = RunnerEngineHealth(engine: "claude", installed: true, auth: "unknown",
                                       accounts: [RunnerEngineAccount(id: "default", auth: "unknown", keychainUnreadable: true)])
        let lines = RunnerPageFormat.accountLines(alone)
        XCTAssertEqual(lines.map { RunnerPageFormat.keychainUnreadableNote($0) }, [keychain])
        XCTAssertNil(RunnerPageFormat.signedOutNote(lines[0], alone: true, engine: "claude"), "unknown is not a sign-out")
        XCTAssertNil(RunnerPageFormat.couldntCheckNote(alone, engine: "claude"), "the row already says why")

        let mixed = RunnerEngineHealth(engine: "claude", installed: true, auth: "unknown",
                                       accounts: [RunnerEngineAccount(id: "default", auth: "unknown", keychainUnreadable: true),
                                                  RunnerEngineAccount(id: "a1", name: "Work", auth: "unknown")])
        XCTAssertEqual(RunnerPageFormat.accountLines(mixed).map { RunnerPageFormat.keychainUnreadableNote($0) }, [keychain, nil])
        XCTAssertNotNil(RunnerPageFormat.couldntCheckNote(mixed, engine: "claude"), "Work's check still got no answer")

        // Only beside unknown: an account that answers is read as it answers.
        let signedIn = RunnerEngineHealth(engine: "claude", installed: true, auth: "yes",
                                          accounts: [RunnerEngineAccount(id: "default", auth: "yes", keychainUnreadable: true)])
        XCTAssertNil(RunnerPageFormat.keychainUnreadableNote(RunnerPageFormat.accountLines(signedIn)[0]))
    }

    func testTheRowShowsDefaultsQuotaAndEachAccountHasItsOwn() throws {
        let wikova = try wikova()
        // One window on the row — the one closest to its limit — and every window on the engine page.
        let claude = RunnerPageFormat.engineWindows(wikova, engine: "claude", now: now)
        XCTAssertEqual(claude.map(\.label), ["Weekly · all models"])
        XCTAssertEqual(claude.map(\.percent), [98])
        XCTAssertEqual(RunnerPageFormat.accountWindows(wikova, engine: "claude", account: "default", now: now).map(\.label),
                       ["5-hour limit", "Weekly · all models"])
        XCTAssertNil(RunnerPageFormat.engineNextAccount(wikova, engine: "claude", now: now), "one account: none to name")
        // With two, the row carries the window of the one a new session starts on, named: Work's 5 hours
        // are nearly spent (91%), so Default. Each one's every window is the engine page's.
        XCTAssertEqual(RunnerPageFormat.engineNextAccount(wikova, engine: "codex", now: now), "Default")
        XCTAssertEqual(RunnerPageFormat.engineWindows(wikova, engine: "codex", now: now).map(\.percent), [20])
        XCTAssertEqual(RunnerPageFormat.accountWindows(wikova, engine: "codex", account: "default", now: now).map(\.percent),
                       [20])
        XCTAssertEqual(RunnerPageFormat.accountWindows(wikova, engine: "codex", account: "1fda3f43", now: now).map(\.percent),
                       [91])
        XCTAssertEqual(RunnerPageFormat.accountWindows(wikova, engine: "codex", account: "gone", now: now), [])
        XCTAssertEqual(RunnerPageFormat.engineWindows(try macMini(), engine: "claude"), [],
                       "a signed-out engine shows no quota")
    }

    /// A Kimi plan with no quota limit reads as a windowless snapshot — `{"provider": "kimi",
    /// "fetchedAt": …}` — said on the account's row as "No quota limit", never "No quota reported" (a
    /// read that failed or never ran; web `kimiNoQuotaLimit`). Only Kimi's windowless read says it, and
    /// only once read: the month's coding share counts though no row draws it, and a windowless Codex
    /// or Claude read stays a missing one.
    func testAWindowlessKimiReadIsNoQuotaLimitNotNoQuotaReported() throws {
        let kimi: [[String: Any]] = [["engine": "kimi", "installed": true, "version": "2.1.1", "auth": "yes",
                                      "accounts": [["id": "default", "auth": "yes", "home": "/root/.kimi-code"],
                                                   ["id": "5c2e91a0", "name": "Work", "auth": "yes",
                                                    "home": "/root/.orbit/kimi-accounts/5c2e91a0"]]]]
        let windowless: [String: Any] = ["provider": "kimi", "fetchedAt": "2026-10-09T00:00:00Z"]
        // Read, and the answer held no window — alone, and beside the runner's other accounts, where
        // `CodexAccounts.snapshot` would collapse Default's windowless read to nil (web's
        // codexAccountSnapshot keeps it: anything besides `provider` is a read).
        let single = try runner(Self.wikovaJSON, ["engines": [["engine": "kimi", "installed": true, "auth": "yes"]],
                                                  "planUsage": ["kimi": windowless]])
        XCTAssertTrue(RunnerPageFormat.accountNoQuotaLimit(single, engine: "kimi", account: "default"))
        let machine = try runner(Self.wikovaJSON, ["engines": kimi,
                                                   "planUsage": ["kimi": ["provider": "kimi",
                                                                          "fetchedAt": "2026-10-09T00:00:00Z",
                                                                          "accounts": ["5c2e91a0": ["provider": "kimi",
                                                                                                    "fiveHour": ["utilization": 40]]]]]])
        XCTAssertTrue(RunnerPageFormat.accountNoQuotaLimit(machine, engine: "kimi", account: "default"))
        XCTAssertFalse(RunnerPageFormat.accountNoQuotaLimit(machine, engine: "kimi", account: "5c2e91a0"),
                       "a window reported is a plan with a limit")
        // A Default stripped to `provider` alone — not even when it was read — is no read at all.
        let unread = try runner(Self.wikovaJSON, ["engines": kimi,
                                                  "planUsage": ["kimi": ["provider": "kimi",
                                                                         "accounts": ["5c2e91a0": ["provider": "kimi",
                                                                                                   "fiveHour": ["utilization": 40]]]]]])
        XCTAssertFalse(RunnerPageFormat.accountNoQuotaLimit(unread, engine: "kimi", account: "default"))
        // An added account's own windowless read says it too: its entry under `accounts` exists.
        let workWindowless = try runner(Self.wikovaJSON, ["engines": kimi,
                                                          "planUsage": ["kimi": ["provider": "kimi",
                                                                                 "fiveHour": ["utilization": 12],
                                                                                 "accounts": ["5c2e91a0": windowless]]]])
        XCTAssertTrue(RunnerPageFormat.accountNoQuotaLimit(workWindowless, engine: "kimi", account: "5c2e91a0"))
        XCTAssertFalse(RunnerPageFormat.accountNoQuotaLimit(workWindowless, engine: "kimi", account: "default"))
        // The month's coding share counts though it is never drawn: a plan reporting it has a limit.
        let monthCode = try runner(Self.wikovaJSON, ["engines": kimi,
                                                     "planUsage": ["kimi": ["provider": "kimi",
                                                                            "monthCode": ["utilization": 30]]]])
        XCTAssertFalse(RunnerPageFormat.accountNoQuotaLimit(monthCode, engine: "kimi", account: "default"))
        // Never read at all, and a windowless read of another engine's — both "No quota reported".
        XCTAssertFalse(RunnerPageFormat.accountNoQuotaLimit(try wikova(), engine: "kimi", account: "default"),
                       "wikova's heartbeat carries no kimi snapshot")
        let claude = try runner(Self.wikovaJSON, ["planUsage": ["provider": "claude",
                                                                "fetchedAt": "2026-10-09T00:00:00Z"]])
        XCTAssertFalse(RunnerPageFormat.accountNoQuotaLimit(claude, engine: "claude", account: "default"))
        XCTAssertFalse(RunnerPageFormat.accountNoQuotaLimit(claude, engine: "codex", account: "default"))
    }

    /// An Antigravity read that ended without an answer says so in place of the buckets (board 08): the
    /// verdict, agy's own words and what to check — Default's on the engine's own snapshot, an added
    /// account's under its id. Not for a signed-out account, not once buckets are back, and not for a
    /// runner that never said why (still "No quota reported").
    func testAnAntigravityQuotaReadThatFailedSaysWhy() throws {
        let eof = "Eligibility check failed: Post \"https://daily-cloudcode-pa.googleapis.com/v1internal:loadCodeAssist\": EOF"
        let accounts: [[String: Any]] = [["id": "default", "auth": "yes", "home": "/Users/derien/.orbit/antigravity/google"],
                                         ["id": "5c2e91a0", "name": "Work", "auth": "unknown",
                                          "home": "/Users/derien/.orbit/antigravity-accounts/5c2e91a0"]]
        func machine(_ planUsage: [String: Any]) throws -> Runner {
            try runner(Self.wikovaJSON, ["engines": [["engine": "antigravity", "installed": true, "version": "1.5.32",
                                                      "auth": "yes", "authSource": "google", "accounts": accounts,
                                                      "planUsage": planUsage]]])
        }
        let now = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-12-16T12:32:00Z"))
        let failed = try machine(["provider": "antigravity",
                                  "readError": ["message": eof, "network": true, "at": "2026-12-16T12:30:00Z"],
                                  "accounts": ["5c2e91a0": ["provider": "antigravity",
                                                            "readError": ["message": "Antigravity is not available in your region",
                                                                          "network": false, "at": "2026-12-16T11:32:00Z"]]]])
        XCTAssertEqual(RunnerPageFormat.accountQuotaReadFailure(failed, engine: "antigravity", account: "default", auth: "yes", now: now),
                       .init(title: "Couldn’t read quota — Google didn’t answer", message: eof,
                             hint: "Check this machine’s network or proxy for googleapis.com · Tried 2m ago"))
        XCTAssertEqual(RunnerPageFormat.accountQuotaReadFailure(failed, engine: "antigravity", account: "5c2e91a0", auth: "unknown", now: now),
                       .init(title: "Couldn’t read quota", message: "Antigravity is not available in your region", hint: "Tried 1h ago"))
        // A signed-out account says Sign In, not why its quota is missing.
        XCTAssertNil(RunnerPageFormat.accountQuotaReadFailure(failed, engine: "antigravity", account: "default", auth: "no", now: now))
        // Buckets are the answer.
        let read = try machine(["provider": "antigravity", "fetchedAt": "2026-12-16T12:30:00Z",
                                "buckets": [["id": "gemini-weekly", "window": "weekly", "remainingFraction": 0.93]],
                                "readError": ["message": eof, "network": true, "at": "2026-12-16T12:30:00Z"]])
        XCTAssertNil(RunnerPageFormat.accountQuotaReadFailure(read, engine: "antigravity", account: "default", auth: "yes", now: now))
        // A runner that never said why: nothing to say beyond "No quota reported".
        let silent = try runner(Self.wikovaJSON, ["engines": [["engine": "antigravity", "installed": true, "auth": "yes",
                                                               "authSource": "google", "accounts": accounts]]])
        XCTAssertNil(RunnerPageFormat.accountQuotaReadFailure(silent, engine: "antigravity", account: "default", auth: "yes", now: now))
        // Only Antigravity reads its quota this way.
        XCTAssertNil(RunnerPageFormat.accountQuotaReadFailure(failed, engine: "codex", account: "default", auth: "yes", now: now))
    }

    /// A machine that reports one provider at a time sends Claude flat, its added accounts' snapshots
    /// at the payload's top level: rebuilding the snapshot without them left every added account
    /// "No quota reported" while Default — whose windows a flat payload's own are — read fine.
    func testAFlatPayloadKeepsEveryAddedAccountsOwnQuota() throws {
        let hpc = try runner(Self.hpcJSON)
        XCTAssertEqual(RunnerPageFormat.accountWindows(hpc, engine: "claude", account: "1e84046c", now: now).map(\.percent),
                       [0, 41])
        XCTAssertEqual(RunnerPageFormat.accountWindows(hpc, engine: "claude", account: "44bf2acd", now: now).map(\.percent),
                       [0, 0])
        XCTAssertEqual(RunnerPageFormat.accountWindows(hpc, engine: "claude", account: "default", now: now).map(\.percent),
                       [84, 77], "Default's are the flat payload's own windows, not an added account's")
        XCTAssertEqual(RunnerPageFormat.accountWindows(hpc, engine: "codex", account: "1e84046c", now: now), [],
                       "a flat Claude payload is no Codex snapshot")
    }

    /// The same machine's Claude row names the account a new session starts on and carries its window:
    /// Default's 5 hours are nearly spent (84%), and of the other two rd's week runs out first.
    func testTheRowNamesTheAccountANewSessionStartsOn() throws {
        let hpc = try runner(Self.hpcJSON)
        let at = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-10-06T22:18:26Z"))
        XCTAssertEqual(RunnerPageFormat.engineNextAccount(hpc, engine: "claude", now: at), "jianghailong.rd@gmail.com")
        let row = try XCTUnwrap(RunnerPageFormat.engineWindows(hpc, engine: "claude", now: at).first)
        XCTAssertEqual([row.label, "\(row.percent)"], ["Weekly · all models", "41"])
        XCTAssertEqual(RunnerPageFormat.engineWindows(hpc, engine: "claude", now: at).count, 1)
    }

    /// An open group's account rows each carry the window that stops that account first: Default's
    /// 5 hours (84%), rd's week (41%).
    func testAnOpenGroupsAccountRowCarriesItsBindingWindow() throws {
        let hpc = try runner(Self.hpcJSON)
        let at = try XCTUnwrap(ISO8601DateFormatter().date(from: "2026-10-06T22:18:26Z"))
        XCTAssertEqual(RunnerPageFormat.accountWindow(hpc, engine: "claude", account: "default", now: at)?.percent, 84)
        XCTAssertEqual(RunnerPageFormat.accountWindow(hpc, engine: "claude", account: "1e84046c", now: at)?.percent, 41)
        XCTAssertNil(RunnerPageFormat.accountWindow(hpc, engine: "codex", account: "1e84046c", now: at))
    }

    func testAFailedUpdateIsTheRowsOnlyOnceItIsAProblem() throws {
        let mini = try macMini()
        XCTAssertEqual(RunnerPageFormat.updateFailedLine(try engine(mini, "claude"), now: now, timeZone: utc),
                       "Update to 2.1.270 failed Sep 13")
        let fresh = RunnerEngineHealth(engine: "claude", installed: true, version: "2.1.284", auth: "yes",
                                       update: RunnerEngineUpdate(status: "failed", at: "2026-09-29T00:00:00Z",
                                                                  okAt: "2026-09-28T12:00:00Z", latest: "2.1.290"))
        XCTAssertNil(RunnerPageFormat.updateFailedLine(fresh, now: now),
                     "a failed pass the updater retries in half an hour is not the row's news")
    }

    func testTheEnginesHeaderSaysWhenItWasChecked() throws {
        XCTAssertEqual(RunnerPageFormat.enginesNote(try wikova(), now: now, timeZone: shanghai), "Checked 7m ago")
        XCTAssertEqual(RunnerPageFormat.enginesNote(try macMini(), now: now, timeZone: shanghai), "Reported Sep 14")
        let unchecked = try runner(Self.wikovaJSON, ["engines": [["engine": "kimi", "installed": true]]])
        XCTAssertNil(RunnerPageFormat.enginesNote(unchecked, now: now))
    }

    func testTheEnginePageListsDefaultAndEachAccountTheRunnerAdded() throws {
        let lines = RunnerPageFormat.accountLines(try engine(try wikova(), "codex"))
        XCTAssertEqual(lines.map(\.name), ["Default", "Work"])
        XCTAssertEqual(lines.map(\.home), ["~/.codex", "~/.orbit/codex-accounts/1fda3f43"])
        XCTAssertEqual(lines.map(\.signInAccount), ["default", "1fda3f43"],
                       "with several, a sign-in names the account it is for")
        XCTAssertEqual(lines.map(\.isDefault), [true, false])

        let single = RunnerPageFormat.accountLines(try engine(try macMini(), "claude"))
        XCTAssertEqual(single.count, 1)
        XCTAssertEqual(single[0].name, "Default")
        XCTAssertEqual(single[0].auth, "no", "the engine's own answer")
        XCTAssertNil(single[0].signInAccount, "and a sign-in for the runner's own login names none")

        let unnamed = RunnerEngineHealth(engine: "claude", installed: true, auth: "yes",
                                         accounts: [RunnerEngineAccount(id: "default", auth: "yes"),
                                                    RunnerEngineAccount(id: "9f00", auth: "yes")])
        XCTAssertEqual(RunnerPageFormat.accountLines(unnamed).map(\.name), ["Default", "Account 9f00"])
    }

    /// Add Account names the account it adds by its number on the machine, Default being the first,
    /// and skips a number an account already goes by (web `defaultAccountName`).
    func testAddAccountNamesTheNewAccountByItsNumber() {
        XCTAssertEqual(RunnerPageFormat.defaultAccountName([]), "Account 2", "a runner listing none has Default alone")
        XCTAssertEqual(RunnerPageFormat.defaultAccountName([RunnerEngineAccount(id: "default")]), "Account 2")
        XCTAssertEqual(RunnerPageFormat.defaultAccountName([RunnerEngineAccount(id: "default"),
                                                            RunnerEngineAccount(id: "3fa91c2e", name: "Work")]),
                       "Account 3")
        XCTAssertEqual(RunnerPageFormat.defaultAccountName([RunnerEngineAccount(id: "default"),
                                                            RunnerEngineAccount(id: "3fa91c2e", name: "Account 3")]),
                       "Account 4")
        XCTAssertEqual(RunnerPageFormat.defaultAccountName([RunnerEngineAccount(id: "default", name: "Account 2")]),
                       "Account 3", "a renamed Default's name is taken too")
    }

    func testARenamedDefaultSaysUnderItsNameThatItIsStillTheMachinesOwnLogin() throws {
        let health = RunnerEngineHealth(engine: "claude", installed: true, auth: "yes", accounts: [
            RunnerEngineAccount(id: "default", name: "jianghailong.main", auth: "yes", home: "/root/.claude"),
            RunnerEngineAccount(id: "29e631a9", name: "jianghailong.orbit", auth: "yes",
                                home: "/root/.orbit/claude-accounts/29e631a9"),
        ])
        let lines = RunnerPageFormat.accountLines(health)
        XCTAssertEqual(lines.map(\.name), ["jianghailong.main", "jianghailong.orbit"])
        XCTAssertEqual(lines.map(\.subtitle), ["~/.claude · Default", "~/.orbit/claude-accounts/29e631a9"])
        XCTAssertEqual(lines.map(\.isDefault), [true, false])

        // Default as it was says nothing more than where it lives.
        let plain = RunnerPageFormat.accountLines(try engine(try wikova(), "codex"))
        XCTAssertEqual(plain.map(\.subtitle), ["~/.codex", "~/.orbit/codex-accounts/1fda3f43"])
    }

    /// A signed-in account whose login lapses within three days says so, in whole days rounded up the
    /// way Claude Code counts them, from the time the runner read — decoded as the server sends it.
    /// Further off, past it, not signed in, or with no time read: nothing.
    func testALoginAboutToLapseSaysHowManyDaysAreLeft() throws {
        let decoded = try JSONDecoder().decode(RunnerEngineAccount.self, from: Data(
            #"{"id":"29e631a9","home":"/root/.orbit/claude-accounts/29e631a9","auth":"yes","loginExpiresAt":"2026-09-17T02:00:00.000Z"}"#.utf8))
        XCTAssertEqual(decoded.loginExpiresAt, "2026-09-17T02:00:00.000Z")

        func line(_ auth: String, _ lapses: String?) -> RunnerPageFormat.AccountLine {
            RunnerPageFormat.accountLines(RunnerEngineHealth(engine: "claude", installed: true, auth: "yes", accounts: [
                RunnerEngineAccount(id: "default", auth: "yes"),
                RunnerEngineAccount(id: "29e631a9", auth: auth, loginExpiresAt: lapses),
            ]))[1]
        }
        func at(_ hours: Double) -> String { ISO8601DateFormatter().string(from: now.addingTimeInterval(hours * 3600)) }
        XCTAssertEqual(RunnerPageFormat.loginExpiresLine(line("yes", at(72)), now: now), "Login expires in 3 days")
        XCTAssertEqual(RunnerPageFormat.loginExpiresLine(line("yes", at(49)), now: now), "Login expires in 3 days",
                       "rounded up, as Claude Code counts")
        XCTAssertEqual(RunnerPageFormat.loginExpiresLine(line("yes", at(30)), now: now), "Login expires in 2 days")
        XCTAssertEqual(RunnerPageFormat.loginExpiresLine(line("yes", at(5)), now: now), "Login expires in 1 day")
        XCTAssertNil(RunnerPageFormat.loginExpiresLine(line("yes", at(73)), now: now), "further off than Claude Code warns")
        XCTAssertNil(RunnerPageFormat.loginExpiresLine(line("yes", at(-1)), now: now), "past it, the runner says signed out")
        XCTAssertNil(RunnerPageFormat.loginExpiresLine(line("no", at(5)), now: now))
        XCTAssertNil(RunnerPageFormat.loginExpiresLine(line("yes", nil), now: now))
    }

    /// Under Signed out, what it costs: this account — or, when it is the engine's only account on that
    /// machine, the engine there. Nothing under an account signed in, or whose answer isn't known.
    func testASignedOutAccountSaysWhatItCosts() {
        let lines = RunnerPageFormat.accountLines(RunnerEngineHealth(engine: "claude", installed: true, auth: "yes", accounts: [
            RunnerEngineAccount(id: "default", auth: "yes"),
            RunnerEngineAccount(id: "29e631a9", auth: "no"),
            RunnerEngineAccount(id: "b93d5a17", auth: "unknown"),
        ]))
        XCTAssertNil(RunnerPageFormat.signedOutNote(lines[0], alone: false, engine: "claude"))
        XCTAssertEqual(RunnerPageFormat.signedOutNote(lines[1], alone: false, engine: "claude"),
                       "Sessions can’t use this account until you sign in again.")
        XCTAssertNil(RunnerPageFormat.signedOutNote(lines[2], alone: false, engine: "claude"))
        XCTAssertEqual(RunnerPageFormat.signedOutNote(lines[1], alone: true, engine: "claude"),
                       "Sessions on this runner can’t use Claude Code until you sign in again.")
    }

    func testARemovalIsTheAccountsItWasAskedFor() {
        let pending = RunnerAccountRemoveState(engine: "codex", account: "1fda3f43", status: "pending", message: nil)
        XCTAssertEqual(RunnerPageFormat.removal(pending, engine: "codex", account: "1fda3f43"),
                       RunnerPageFormat.AccountRemoval(pending: true, refused: nil))
        XCTAssertNil(RunnerPageFormat.removal(pending, engine: "codex", account: "default"))
        XCTAssertNil(RunnerPageFormat.removal(pending, engine: "claude", account: "1fda3f43"))
        let refused = RunnerAccountRemoveState(engine: "codex", account: "1fda3f43", status: "failed",
                                               message: "a session is running on this account")
        XCTAssertEqual(RunnerPageFormat.removal(refused, engine: "codex", account: "1fda3f43")?.refused,
                       "a session is running on this account")
    }

    func testARefusalOverSessionsInTheAccountListsThem() throws {
        let json = """
        {"engine":"codex","account":"1fda3f43","status":"failed","message":"in use",
         "sessions":[{"id":"a","title":"Fix login","status":"RUNNING"},
                     {"id":"b","title":"  ","status":"AWAITING_INPUT"},
                     {"id":"c","title":"Old","status":"SOMETHING_NEW"},
                     {"title":"no id"}]}
        """
        let state = try JSONDecoder().decode(RunnerAccountRemoveState.self, from: Data(json.utf8))
        // One this build can't read is dropped; an unknown status is nil, not a failure.
        XCTAssertEqual(state.sessions.map(\.id), ["a", "b", "c"])
        XCTAssertNil(state.sessions[2].status)

        let removal = try XCTUnwrap(RunnerPageFormat.removal(state, engine: "codex", account: "1fda3f43"))
        XCTAssertEqual(removal.refused,
                       "This Codex account can’t be removed while 3 sessions on it can’t move to another account — sign in another account, or end them below; then remove the account")
        XCTAssertEqual(removal.blocking.map(\.title), ["Fix login", "Untitled session", "Old"])
        XCTAssertEqual(removal.blocking.map(\.label), ["Running", "Waiting for input", nil])
        XCTAssertEqual(removal.blocking.map(\.tone), [.ok, .warn, .muted])

        let one = RunnerAccountRemoveState(engine: "claude", account: "5dd14473", status: "failed", message: "in use",
                                           sessions: [RunnerAccountRemoveSession(id: "a", title: "Fix login", status: .pending)])
        XCTAssertEqual(RunnerPageFormat.removal(one, engine: "claude", account: "5dd14473")?.refused,
                       "This Claude Code account can’t be removed while a session on it can’t move to another account — sign in another account, or end the session below; then remove the account")

        // From an older server: no list, and the machine's own words.
        let older = try JSONDecoder().decode(RunnerAccountRemoveState.self, from: Data(
            #"{"engine":"codex","account":"1fda3f43","status":"failed","message":"in use"}"#.utf8))
        XCTAssertEqual(older.sessions, [])
        XCTAssertEqual(RunnerPageFormat.removal(older, engine: "codex", account: "1fda3f43"),
                       RunnerPageFormat.AccountRemoval(pending: false, refused: "in use"))
    }

    /// A removal under way that moved the account's sessions to another account says so while it waits
    /// for them to leave (web `runnerAccountMovingOne`/`Many`).
    func testARemovalWaitingOnTheSessionsItMovedSaysSo() throws {
        let many = try JSONDecoder().decode(RunnerAccountRemoveState.self, from: Data(
            #"{"engine":"codex","account":"1fda3f43","status":"pending","message":null,"moving":16}"#.utf8))
        let removal = try XCTUnwrap(RunnerPageFormat.removal(many, engine: "codex", account: "1fda3f43"))
        XCTAssertTrue(removal.pending)
        XCTAssertNil(removal.refused)
        XCTAssertEqual(removal.moving,
                       "Moving 16 sessions to another Codex account — this one is removed once they have left, after their turns if any are running")
        let one = RunnerAccountRemoveState(engine: "claude", account: "5dd14473", status: "pending", message: nil, moving: 1)
        XCTAssertEqual(RunnerPageFormat.removal(one, engine: "claude", account: "5dd14473")?.moving,
                       "Moving a session to another Claude Code account — this one is removed once it has left, after its turn if one is running")
        let none = RunnerAccountRemoveState(engine: "codex", account: "1fda3f43", status: "pending", message: nil)
        XCTAssertNil(RunnerPageFormat.removal(none, engine: "codex", account: "1fda3f43")?.moving)
    }

    func testUpdateEnginesNowSaysWhereItGot() {
        typealias Line = RunnerPageFormat.UpdateRelayLine
        let queued = RunnerInstallState(status: "pending", engine: nil, command: nil, message: nil, mode: "update")
        XCTAssertEqual(RunnerPageFormat.updateRelayLines(queued),
                       [Line("Queued — the runner picks this up on its next check-in.")])
        XCTAssertTrue(RunnerPageFormat.engineUpdateInFlight(queued))
        let running = RunnerInstallState(status: "installing", engine: nil, command: nil, message: nil, mode: "update")
        XCTAssertEqual(RunnerPageFormat.updateRelayLines(running), [Line("Updating this machine’s engine CLIs…")])
        let done = RunnerInstallState(status: "done", engine: nil, command: nil,
                                      message: "Claude Code updated 2.1.284 → 2.1.290\nCodex — 5 sessions running, it'll update once they finish",
                                      mode: "update")
        XCTAssertEqual(RunnerPageFormat.updateRelayLines(done), [Line("Nothing here needs your attention.")])
        XCTAssertFalse(RunnerPageFormat.engineUpdateInFlight(done))
        let quiet = RunnerInstallState(status: "done", engine: nil, command: nil, message: nil, mode: "update")
        XCTAssertEqual(RunnerPageFormat.updateRelayLines(quiet), [Line("Nothing to update.")])
        let install = RunnerInstallState(status: "pending", engine: "kimi", command: nil, message: nil, mode: "install")
        XCTAssertEqual(RunnerPageFormat.updateRelayLines(install), [], "an install is not an update")
        XCTAssertFalse(RunnerPageFormat.engineUpdateInFlight(install))
    }

    /// Only the engines that need someone, and the failed ones red — the web report's rule.
    func testUpdateEnginesNowListsOnlyWhatNeedsSomeone() {
        typealias Line = RunnerPageFormat.UpdateRelayLine
        let failed = RunnerInstallState(status: "failed", engine: nil, command: "orbit engine-update", message: [
            "Claude Code — already up to date (2.1.323)",
            "Codex — 5 sessions running, it'll update once they finish",
            "Kimi Code — updater finished, but its version couldn't be read",
            "OpenCode — update timed out after 5m0s",
            "Antigravity — installed but does not run: signal: killed",
            "Gemini — owned by another user, left alone",
            "Cursor CLI — update failed: npm error code EACCES",
            "DeepSeek Harness — fixed supported version 0.2.0-rc.2",
        ].joined(separator: "\n"), mode: "update")
        XCTAssertEqual(RunnerPageFormat.updateRelayLines(failed), [
            Line("OpenCode — update timed out after 5m0s", failed: true),
            Line("Antigravity — installed but does not run: signal: killed", failed: true),
            Line("Gemini — owned by another user, left alone"),
            Line("Cursor CLI — update failed: npm error code EACCES", failed: true),
        ])
    }

    // MARK: Workspaces

    func testAWorkspaceRowSaysWhereItWorks() throws {
        let rows = try workspaces()
        XCTAssertEqual(rows.map { RunnerPageFormat.workspaceLine($0) },
                       ["~/orbit · Worktrees", "~/wikova-develop · Worktrees", "~/wikova"])
        XCTAssertEqual(RunnerPageFormat.tildePath("/root"), "~")
        XCTAssertEqual(RunnerPageFormat.tildePath("/home/longde/src/app"), "~/src/app")
        XCTAssertEqual(RunnerPageFormat.tildePath("/Users/longde"), "~")
        XCTAssertEqual(RunnerPageFormat.tildePath("/rootless/x"), "/rootless/x")
        XCTAssertEqual(RunnerPageFormat.tildePath("/home/"), "/home/")
        XCTAssertEqual(RunnerPageFormat.tildePath("/srv/orbit"), "/srv/orbit")
    }

    /// The count and the workspace row spell one id two ways — a public id on the row, the stored UUID
    /// where a count came from somewhere that never passed the rewrite — and are still one workspace.
    func testRunningCountsAreMatchedByTheIdItself() throws {
        let rows = try workspaces()
        let uuid = "0199b111-0000-7000-8000-000000000001"
        let counts = [
            WorkspaceSessionCounts(workspaceId: PublicID.toPublic(uuid), active: 5, running: 4, jobs: 0, needsYou: 1),
            WorkspaceSessionCounts(workspaceId: "0199b111-0000-7000-8000-000000000002", active: 1, running: nil,
                                   jobs: nil, needsYou: nil),
        ]
        XCTAssertNotEqual(PublicID.toPublic(uuid), uuid, "the fixture has to spell it the other way")
        XCTAssertEqual(rows.map { RunnerPageFormat.runningCount($0, counts: counts) }, [4, 0, 0])
        // The one with something running first, wherever it was; the rest by name.
        XCTAssertEqual(RunnerPageFormat.listedWorkspaces(rows.reversed(), counts: counts).map(\.name),
                       [rows[0].name] + rows.dropFirst().map(\.name).sorted { $0.lowercased() < $1.lowercased() })
    }

    // MARK: About This Runner

    func testAboutSaysWhetherTheVersionIsTheLatestOrWhenItWillBe() throws {
        let wikova = try wikova()
        XCTAssertEqual(RunnerPageFormat.versionValue(wikova, latest: "0.1.197"), "0.1.197 · Latest")
        XCTAssertEqual(RunnerPageFormat.versionValue(wikova, latest: "0.1.180"), "0.1.197 · Latest")
        XCTAssertEqual(RunnerPageFormat.versionValue(wikova, latest: "0.1.198"),
                       "0.1.197 · 0.1.198 installs when no turn is running")
        XCTAssertEqual(RunnerPageFormat.versionValue(wikova, latest: nil), "0.1.197")
        XCTAssertEqual(RunnerPageFormat.versionValue(try macMini(), latest: "0.1.197"), "0.1.155",
                       "a runner that can't update itself says so in Needs Attention, not here")
        XCTAssertEqual(RunnerPageFormat.runsAsValue(wikova), "root")
        XCTAssertEqual(RunnerPageFormat.runsAsValue(try macMini()), "regular user")
        XCTAssertNil(RunnerPageFormat.runsAsValue(try runner(Self.wikovaJSON, ["runsAsRoot": NSNull()])))
        XCTAssertEqual(RunnerPageFormat.lastCheckIn(wikova, now: now), "Just now")
        XCTAssertEqual(RunnerPageFormat.lastCheckIn(try macMini(), now: now), "14d ago")
        XCTAssertEqual(RunnerPageFormat.registered(wikova, now: now, timeZone: shanghai), "Jun 18")
        XCTAssertEqual(RunnerPageFormat.registered(try macMini(), now: now, timeZone: shanghai), "Nov 2, 2025")
    }

    // MARK: times

    func testTimesAreTheReadersAndInTheMocksWords() throws {
        XCTAssertEqual(RunnerPageFormat.resetsWhen("2026-09-29T02:59:59Z", now: now, timeZone: shanghai), "10:59 AM")
        XCTAssertEqual(RunnerPageFormat.resetsWhen("2026-10-02T03:59:59Z", now: now, timeZone: shanghai),
                       "Fri, Oct 2 at 11:59 AM")
        XCTAssertEqual(RunnerPageFormat.resetsWhen("2026-09-29T02:59:59Z", now: now, timeZone: utc),
                       "2:59 AM", "the same instant, read where the reader is")
        XCTAssertNil(RunnerPageFormat.resetsWhen("not a time", now: now))
        let row = try XCTUnwrap(RunnerPageFormat.accountWindows(try wikova(), engine: "claude", account: "default", now: now).first)
        XCTAssertEqual(RunnerPageFormat.resetsLine(row, now: now, timeZone: shanghai), "Resets 10:59 AM")
        XCTAssertEqual(RunnerPageFormat.lastSeen("2026-09-14T14:25:09Z", timeZone: shanghai), "Sep 14, 10:25 PM")
        XCTAssertEqual(RunnerPageFormat.day("2026-09-13T16:54:10Z", now: now, timeZone: utc), "Sep 13")
        XCTAssertEqual(RunnerPageFormat.day("2025-12-31T20:00:00Z", now: now, timeZone: utc), "Dec 31, 2025")
    }

    // MARK: Add Runner

    func testTheInstallCommandIsTheInstancesOwn() throws {
        XCTAssertEqual(RunnerPageFormat.origin(try XCTUnwrap(URL(string: "https://orbitd.io"))), "https://orbitd.io")
        XCTAssertEqual(RunnerPageFormat.origin(try XCTUnwrap(URL(string: "https://orbitd.io/"))), "https://orbitd.io")
        XCTAssertEqual(RunnerPageFormat.origin(try XCTUnwrap(URL(string: "http://127.0.0.1:8787/"))),
                       "http://127.0.0.1:8787")
        XCTAssertEqual(RunnerPageFormat.installCommand(.macOS, origin: "https://orbitd.io"),
                       "curl -fsSL https://orbitd.io/install.sh | bash")
        XCTAssertEqual(RunnerPageFormat.installCommand(.linux, origin: "https://orbitd.io"),
                       "curl -fsSL https://orbitd.io/install.sh | bash")
        XCTAssertEqual(RunnerPageFormat.installCommand(.windows, origin: "https://orbitd.io"),
                       "irm https://orbitd.io/install.ps1 | iex")
        XCTAssertEqual(RunnerPageCopy.RUNNER_WINDOWS_NOTE, "Run this in PowerShell. It needs Git for Windows, and offers to install it if it is missing.")
        XCTAssertEqual(RunnerPageFormat.Platform.allCases.map(\.label), ["Linux", "macOS", "Windows"])
    }

    func testTheDeviceCodeIsReadOnceItIsAllThere() {
        XCTAssertEqual(RunnerPageFormat.deviceCode("ABCDE-FGH23"), "ABCDE-FGH23")
        XCTAssertEqual(RunnerPageFormat.deviceCode(" abcde fgh23 "), "ABCDE-FGH23", "as typed on a phone")
        XCTAssertEqual(RunnerPageFormat.deviceCode("abcdefgh23"), "ABCDE-FGH23", "without its dash")
        XCTAssertNil(RunnerPageFormat.deviceCode("ABCD-1234"), "not all there yet")
        XCTAssertNil(RunnerPageFormat.deviceCode("ABCDE-FGH234"))
        XCTAssertNil(RunnerPageFormat.deviceCode(""))
    }

    func testTheWaitEndsOnTheFirstRunnerThatWasNotOnlineWhenItBegan() throws {
        let wikova = try wikova()
        let mini = try macMini()
        let baseline = RunnerPageFormat.onlineIDs([wikova, mini])
        XCTAssertEqual(baseline, [wikova.id])
        XCTAssertNil(RunnerPageFormat.newlyOnline([wikova, mini], baseline: baseline))
        let fresh = try runner(Self.macMiniJSON, ["id": "0199a0c4-7a1e-7c3e-9d4f-2a6b8c0d1eff", "name": "new-box",
                                                  "online": true, "status": "ONLINE"])
        XCTAssertEqual(RunnerPageFormat.newlyOnline([wikova, mini, fresh], baseline: baseline)?.name, "new-box")
    }
}
