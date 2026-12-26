import Foundation
import XCTest
@testable import OrbitKit

/// The wiki under server execution says the web's words on the native pages (design §2.2, mock 35, P9): Activity's
/// Runs — each run's row and each call's row of its log — the System model's five states, the settings page and
/// Set up while the server runs the account's wiki, and the plan's line under Draft plan (owner's call 2026-10-08).
///
/// Three halves, each a failure — never an `XCTSkip` — when its counterpart goes missing:
/// - the cases in `src/shared/src/wiki-server-execution.fixture.json`, which the web's `lib/wikiRuns.test.ts` reads too;
/// - every word looked up as a declaration in the web file it mirrors (`lib/wikiRuns.ts`, `lib/wikiReviewMode.ts`,
///   `lib/wikiHealth.ts`, `lib/wikiPlan.ts`);
/// - the read's limits and fields held to `contracts/wiki.contract.json` `jobs.read`, `jobs.executor.read` and
///   `systemModel.read`, and the models round-tripping every field the contract names.
final class WikiServerExecutionCopyParityTests: XCTestCase {

    private static let runsLib = "src/web/src/lib/wikiRuns.ts"
    private static let modeLib = "src/web/src/lib/wikiReviewMode.ts"
    private static let healthLib = "src/web/src/lib/wikiHealth.ts"
    private static let planLib = "src/web/src/lib/wikiPlan.ts"
    private static let fixturePath = "src/shared/src/wiki-server-execution.fixture.json"
    private static let contractPath = "contracts/wiki.contract.json"

    private struct Missing: Error, CustomStringConvertible {
        let file: String
        var description: String {
            "\(file) was not found above this test file. The server's runs and settings are one half of a pair; if the "
                + "other half moved, move this check with it rather than deleting it."
        }
    }

    private func find(_ relative: String) throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) { return candidate }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(file: relative)
    }

    /// A web source with string concatenations joined and every run of whitespace as one space.
    private func web(_ relative: String) throws -> String {
        try String(contentsOf: find(relative), encoding: .utf8)
            .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
    }

    // MARK: the fixture

    private struct Fixture: Decodable {
        struct Settings: Decodable {
            struct Field: Decodable {
                let label: String
                let note: String
            }
            struct Form: Decodable {
                let fields: [Field]
            }
            struct Model: Decodable {
                struct Status: Decodable {
                    let state: String
                    let model: String?
                }
                let status: Status
                let label: String
                let state: String
                let tone: String
            }
            let rows: [String]
            let form: Form
            let maintenanceNote: String
            let privacy: String
            let systemModel: String
            let models: [Model]
        }
        struct Runs: Decodable {
            struct Duration: Decodable {
                let seconds: Double
                let says: String
            }
            struct Case: Decodable {
                let name: String
                let job: WikiJob
                let kind: String
                let mark: String
                let tone: String
                let state: String
                let text: String
                let when: String
                let foot: String
            }
            struct Row: Decodable {
                let call: String
                let state: String
                let retries: String?
                let tone: String
                let waited: String
                let ran: String
                let tokens: String
                let line: String
                let error: String?
            }
            struct Call: Decodable {
                let name: String
                let call: WikiJobCall
                let row: Row
            }
            /// What a maintenance run read of the repository, as a tag on its row (design §7.4).
            struct Tier: Decodable {
                let name: String
                let repo: WikiJob.Repo?
                let tier: String?
                let tone: String?
                let reason: String?
            }
            let title: String
            let none: String
            let kinds: [String: String]
            let callsTitle: String
            let columns: [String]
            let durations: [Duration]
            let cases: [Case]
            let tiers: [Tier]
            let calls: [Call]
        }
        /// The plan's words while the server drafts it (owner's call 2026-10-08, mock 35's Plan card, and the review
        /// of the first delivery): who drafts, the line beside Draft plan, the empty page's note and body, and the
        /// Redraft… dialog's sentence.
        struct Plan: Decodable {
            struct Redraft: Decodable {
                struct From: Decodable {
                    let version: Int
                    let inForce: Bool
                }
                let from: From?
                let says: String
            }
            let drafter: String
            let note: String
            let emptyNote: String
            let emptyText: String
            let redraftNotes: [Redraft]
        }
        let now: String
        let settings: Settings
        let plan: Plan
        let runs: Runs
    }

    private func fixture() throws -> Fixture {
        try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: find(Self.fixturePath)))
    }

    private func now(_ shared: Fixture) throws -> Date {
        try XCTUnwrap(RelativeTime.parse(shared.now), "the fixture's now is an instant")
    }

    /// Each run's row, as `WikiRunsLogic` says it, and the line under its call log.
    func testEveryRunSaysTheFixturesWords() throws {
        let shared = try fixture()
        let now = try now(shared)
        XCTAssertFalse(shared.runs.cases.isEmpty)
        for one in shared.runs.cases {
            let row = WikiRunsLogic.row(one.job, now: now)
            XCTAssertEqual(row.kind, one.kind, one.name)
            XCTAssertEqual(row.mark.rawValue, one.mark, "\(one.name): mark")
            XCTAssertEqual(row.tone.rawValue, one.tone, "\(one.name): tone")
            XCTAssertEqual(row.state, one.state, "\(one.name): state")
            XCTAssertEqual(row.text, one.text, "\(one.name): text")
            XCTAssertEqual(row.when, one.when, "\(one.name): when")
            XCTAssertEqual(WikiRunsLogic.foot(one.job), one.foot, "\(one.name): foot")
        }
        // Every state a run can be in is a case, and every kind has its word.
        XCTAssertEqual(Set(shared.runs.cases.map(\.job.state)), Set(WikiJobState.contractOrder))
        for kind in WikiJobKind.contractOrder {
            XCTAssertEqual(WikiRunsCopy.kind(kind), shared.runs.kinds[kind.rawValue], kind.rawValue)
        }
        XCTAssertEqual(Set(shared.runs.kinds.keys), Set(WikiJobKind.contractOrder.map(\.rawValue)))
        XCTAssertEqual(WikiRunsCopy.runs, shared.runs.title)
        XCTAssertEqual(WikiRunsCopy.none, shared.runs.none)
    }

    /// Each run's tier tag, as `WikiRunsLogic.tier` says it — read through the job's own decoding, as the read hands it.
    func testEveryRunsTierSaysTheFixturesWords() throws {
        let shared = try fixture()
        XCTAssertFalse(shared.runs.tiers.isEmpty)
        for one in shared.runs.tiers {
            let job = WikiJob(id: "j", kind: .maintain, state: .succeeded, createdAt: shared.now, repo: one.repo)
            let said = WikiRunsLogic.tier(job)
            XCTAssertEqual(said?.tier, one.tier, one.name)
            XCTAssertEqual(said?.tone.rawValue, one.tone, "\(one.name): tone")
            XCTAssertEqual(said?.reason, one.reason, "\(one.name): reason")
        }
        XCTAssertEqual(Set(shared.runs.tiers.compactMap(\.repo?.tier)), Set(WikiRepoTier.contractOrder), "every tier is a case")
        // The tier words are the web's shared catalog keys (`WIKI_RUN_TIER_WORDS`).
        let lib = try web(Self.runsLib)
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        for (tier, key) in [(WikiRepoTier.git, OrbitL10n.Wiki.runTierGit), (.folder, OrbitL10n.Wiki.runTierFolder),
                            (.sessions, OrbitL10n.Wiki.runTierSessions)] {
            XCTAssertTrue(lib.contains("\(tier.rawValue): enT('\(key)'),"), "the tier \(tier.rawValue) drifted in \(Self.runsLib)")
            XCTAssertEqual(WikiRunsCopy.tier(tier, l10n: en), en.t(key))
            XCTAssertEqual(WikiRunsCopy.tier(tier, l10n: zh), zh.t(key))
        }
        XCTAssertTrue(lib.contains("export const WIKI_RUN_TIER_WORDS: Record<WikiRepoTier, string> = {"))
        // A job read with no repo key — an older control plane — has no tag.
        let older = try JSONDecoder().decode(WikiJob.self, from: Data(#"{"id":"j","kind":"maintain","state":"succeeded"}"#.utf8))
        XCTAssertNil(older.repo)
        XCTAssertNil(WikiRunsLogic.tier(older))
    }

    /// Each call's row of a run's log, as `WikiRunsLogic.callRow` says it.
    func testEveryCallSaysTheFixturesWords() throws {
        let shared = try fixture()
        let now = try now(shared)
        XCTAssertFalse(shared.runs.calls.isEmpty)
        for one in shared.runs.calls {
            let row = WikiRunsLogic.callRow(one.call, now: now)
            XCTAssertEqual(row.call, one.row.call, one.name)
            XCTAssertEqual(row.state, one.row.state, "\(one.name): state")
            XCTAssertEqual(row.retries, one.row.retries, "\(one.name): retries")
            XCTAssertEqual(row.tone.rawValue, one.row.tone, "\(one.name): tone")
            XCTAssertEqual(row.waited, one.row.waited, "\(one.name): waited")
            XCTAssertEqual(row.ran, one.row.ran, "\(one.name): ran")
            XCTAssertEqual(row.tokens, one.row.tokens, "\(one.name): tokens")
            XCTAssertEqual(row.line, one.row.line, "\(one.name): line")
            XCTAssertEqual(row.error, one.row.error, "\(one.name): error")
        }
        XCTAssertEqual([WikiRunsCopy.call, WikiRunsCopy.callState, WikiRunsCopy.callWaited, WikiRunsCopy.callRan, WikiRunsCopy.callTokens],
                       shared.runs.columns)
        XCTAssertEqual(WikiRunsCopy.callsTitle, shared.runs.callsTitle, "the log's name, the section a run's page lists its calls under")
        for one in shared.runs.durations {
            XCTAssertEqual(WikiRunsLogic.duration(one.seconds), one.says, "\(one.seconds) s")
        }
    }

    /// The System model's states and name, and the settings page's server words.
    func testTheModelAndTheSettingsSayTheFixturesWords() throws {
        let shared = try fixture()
        XCTAssertEqual(shared.settings.models.map(\.status.state), WikiSystemModelState.contractOrder.map(\.rawValue))
        for one in shared.settings.models {
            let state = try XCTUnwrap(WikiSystemModelState(rawValue: one.status.state))
            XCTAssertEqual(WikiRunsCopy.systemModelLabel(one.status.model), one.label, one.status.state)
            XCTAssertEqual(WikiRunsCopy.modelState(state), one.state, one.status.state)
            XCTAssertEqual(WikiRunsLogic.modelTone(state).rawValue, one.tone, one.status.state)
        }
        XCTAssertEqual(WikiRunsCopy.systemModel, shared.settings.systemModel)
        let settings = shared.settings
        XCTAssertEqual([WikiModeCopy.status, WikiModeCopy.repoFrom, WikiModeCopy.model, WikiModeCopy.dailyLimit, WikiModeCopy.lookback],
                       settings.rows)
        XCTAssertEqual([WikiModeCopy.repoFrom, WikiModeCopy.model, WikiModeCopy.dailyLimit, WikiModeCopy.lookback],
                       settings.form.fields.map(\.label))
        XCTAssertEqual([WikiModeCopy.repoFromNote, WikiModeCopy.modelNote, WikiModeCopy.dailyLimitNote, WikiModeCopy.lookbackNote],
                       settings.form.fields.map(\.note))
        XCTAssertEqual(WikiModeCopy.maintenanceNoteServer, settings.maintenanceNote)
        XCTAssertEqual(WikiModeCopy.privacyNote, settings.privacy)
    }

    /// The plan's words that name a drafter: the System model's — the same words the web's Plan card, empty plan
    /// and Redraft… dialog draw.
    func testThePlanSaysTheFixturesWordsUnderDraftPlan() throws {
        let shared = try fixture()
        XCTAssertEqual(WikiPlanCopy.drafterServer, shared.plan.drafter)
        // Activity's Plan card: the short line beside Draft plan.
        XCTAssertEqual(WikiPlanCopy.noteServer, shared.plan.note)
        // The plan's empty page: its note, and the body that names the System model.
        XCTAssertEqual(WikiPlanCopy.emptyNoteServer, shared.plan.emptyNote)
        XCTAssertEqual(WikiPlanCopy.emptyText, shared.plan.emptyText)
        XCTAssertEqual(shared.plan.redraftNotes.count, 3, "a fresh draft, one from the plan in force, one from a draft")
        for row in shared.plan.redraftNotes {
            let from = row.from.map { (version: $0.version, inForce: $0.inForce) }
            XCTAssertEqual(WikiPlanCopy.redraftNote(from: from), row.says)
        }
        // What is drafting: the job's card names the System model too.
        let drafting = try JSONDecoder().decode(WikiPlanJob.self, from: Data(#"{"id":"job-drafting","kind":"draft","state":"running","provider":null,"attempt":1,"attemptsMax":3}"#.utf8))
        let card = try XCTUnwrap(WikiPlanLogic.jobCard(drafting, now: Date(), runnerOnline: true,
                                                       failed: nil, inForce: false, directory: nil))
        XCTAssertTrue(card.text.hasPrefix("\(shared.plan.drafter) · "), "the drafting card names the System model: \(card.text)")
        // The web says the same words via shared catalog keys in both en and zh-Hans.
        let lib = try web(Self.planLib)
        try assertDeclared(lib, Self.planLib, [("WIKI_PLAN_DRAFTER_SERVER", WikiPlanCopy.drafterServer),
                                               ("WIKI_PLAN_NOTE_SERVER", WikiPlanCopy.noteServer),
                                               ("WIKI_PLAN_EMPTY_NOTE_SERVER", WikiPlanCopy.emptyNoteServer),
                                               ("WIKI_PLAN_EMPTY_TEXT", WikiPlanCopy.emptyText)])
        for key in [OrbitL10n.Wiki.planNoteServer, OrbitL10n.Wiki.planEmptyText, OrbitL10n.Wiki.planDraftingAttempt,
                    OrbitL10n.Wiki.planRedraftNote, OrbitL10n.Wiki.planRedraftNoteInForce, OrbitL10n.Wiki.planRedraftNoteDraft] {
            XCTAssertTrue(lib.contains("'\(key)'"), "\(Self.planLib) no longer references \(key)")
            XCTAssertNotNil(OrbitL10n.message(key, language: .zhHans), "zh-Hans missing for \(key)")
        }
    }

    // MARK: the web's declarations

    private func assertDeclared(_ source: String, _ file: String, _ constants: [(String, (OrbitL10n) -> String)], line: UInt = #line) throws {
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        let re = try NSRegularExpression(pattern: #"export const (\w+) = enT\('([a-zA-Z0-9_.]+)'\);"#)
        var keys: [String: String] = [:]
        for m in re.matches(in: source, range: NSRange(source.startIndex..., in: source)) {
            keys[String(source[Range(m.range(at: 1), in: source)!])] = String(source[Range(m.range(at: 2), in: source)!])
        }
        for (name, fn) in constants {
            let key = try XCTUnwrap(keys[name], "\(name) is not declared via enT(...) in \(file)", line: line)
            XCTAssertEqual(fn(en), en.t(key), "\(name) en mismatch for \(key)", line: line)
            XCTAssertEqual(fn(zh), zh.t(key), "\(name) zh-Hans mismatch for \(key)", line: line)
            XCTAssertFalse(fn(zh).isEmpty, "\(name) missing zh-Hans for \(key)", line: line)
        }
    }

    /// Every word the Runs band and a run's page say is backed by the same shared catalog key in en and zh-Hans.
    func testEveryRunsWordIsTheWebsDeclaration() throws {
        let lib = try web(Self.runsLib)
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        try assertDeclared(lib, Self.runsLib, [
            ("WIKI_RUNS", WikiRunsCopy.runs),
            ("WIKI_RUN_QUEUED", WikiRunsCopy.queued),
            ("WIKI_RUN_RUNNING", WikiRunsCopy.running),
            ("WIKI_RUN_WAITING_RUNNER", WikiRunsCopy.waitingRunner),
            ("WIKI_RUN_WAITING_MODEL", WikiRunsCopy.waitingModel),
            ("WIKI_RUN_DONE", WikiRunsCopy.done),
            ("WIKI_RUN_FAILED", WikiRunsCopy.failed),
            ("WIKI_RUN_CANCELLED", WikiRunsCopy.cancelled),
            ("WIKI_RUN_NEXT_IN_LINE", WikiRunsCopy.nextInLine),
            ("WIKI_RUN_STARTING", WikiRunsCopy.starting),
            ("WIKI_RUN_NO_RESULT", WikiRunsCopy.noResult),
            ("WIKI_CALLS", WikiRunsCopy.callsTitle),
            ("WIKI_CALL", WikiRunsCopy.call),
            ("WIKI_CALL_STATE", WikiRunsCopy.callState),
            ("WIKI_CALL_WAITED", WikiRunsCopy.callWaited),
            ("WIKI_CALL_RAN", WikiRunsCopy.callRan),
            ("WIKI_CALL_TOKENS", WikiRunsCopy.callTokens),
            ("WIKI_RUN_SO_FAR", WikiRunsCopy.soFar),
            ("WIKI_RUNS_NONE", WikiRunsCopy.none),
            ("WIKI_SYSTEM_MODEL", WikiRunsCopy.systemModel),
        ])
        XCTAssertTrue(lib.contains("export const WIKI_NO_VALUE = '\(WikiRunsCopy.noValue)';"))
        let callStatePairs: [(String, (OrbitL10n) -> String)] = [
            ("WIKI_CALL_QUEUED", { WikiRunsCopy.callQueued($0) }),
            ("WIKI_CALL_RUNNING", { WikiRunsCopy.callRunning($0) }),
            ("WIKI_CALL_DONE", { WikiRunsCopy.callDone($0) }),
            ("WIKI_CALL_FAILED", { WikiRunsCopy.callFailed($0) }),
            ("WIKI_CALL_CANCELLED", { WikiRunsCopy.callCancelled($0) }),
        ]
        for (name, fn) in callStatePairs {
            XCTAssertTrue(lib.contains("export const \(name) = "), "\(name) missing in \(Self.runsLib)")
            XCTAssertFalse(fn(zh).isEmpty, "\(name) missing zh-Hans")
        }
        let kindKeys: [(WikiJobKind, String)] = [
            (.maintain, OrbitL10n.Wiki.runKindMaintain), (.planDraft, OrbitL10n.Wiki.runKindPlanDraft),
            (.planRevise, OrbitL10n.Wiki.runKindPlanRevise), (.docsBuild, OrbitL10n.Wiki.runKindDocsBuild),
            (.docsFollow, OrbitL10n.Wiki.runKindDocsFollow), (.articles, OrbitL10n.Wiki.runKindArticles),
            (.verify, OrbitL10n.Wiki.runKindVerify), (.import, OrbitL10n.Wiki.runKindImport),
            (.smoke, OrbitL10n.Wiki.runKindSmoke),
        ]
        for (kind, key) in kindKeys {
            XCTAssertTrue(lib.contains("\(kind.rawValue): enT('\(key)'),"), "the kind \(kind.rawValue) drifted in \(Self.runsLib)")
            XCTAssertEqual(WikiRunsCopy.kind(kind, l10n: en), en.t(key))
            XCTAssertEqual(WikiRunsCopy.kind(kind, l10n: zh), zh.t(key))
        }
        let stateKeys: [(WikiSystemModelState, String)] = [
            (.up, OrbitL10n.Wiki.modelStateUp), (.workerNotRunning, OrbitL10n.Wiki.modelStateWorkerNotRunning),
            (.unconfigured, OrbitL10n.Wiki.modelStateUnconfigured), (.authFailed, OrbitL10n.Wiki.modelStateAuthFailed),
            (.down, OrbitL10n.Wiki.modelStateDown),
        ]
        for (state, key) in stateKeys {
            XCTAssertTrue(lib.contains("\(state.rawValue): enT('\(key)'),"), "the state \(state.rawValue) drifted in \(Self.runsLib)")
            XCTAssertEqual(WikiRunsCopy.modelState(state, l10n: en), en.t(key))
            XCTAssertEqual(WikiRunsCopy.modelState(state, l10n: zh), zh.t(key))
        }
        for key in [
            OrbitL10n.Wiki.runsAhead, OrbitL10n.Wiki.runWaited, OrbitL10n.Wiki.runRetryingIn,
            OrbitL10n.Wiki.runCallsEnded, OrbitL10n.Wiki.runNextCallFirst, OrbitL10n.Wiki.runNextCallAhead,
            OrbitL10n.Wiki.runCalls, OrbitL10n.Wiki.runTokens, OrbitL10n.Wiki.runTook, OrbitL10n.Wiki.runStartedAgo,
            OrbitL10n.Wiki.callAheadNext, OrbitL10n.Wiki.callAheadCount, OrbitL10n.Wiki.callRetries,
            OrbitL10n.Wiki.callRan, OrbitL10n.Wiki.runFoot, OrbitL10n.Wiki.runShowingLast,
        ] {
            XCTAssertTrue(lib.contains("'\(key)'"), "\(Self.runsLib) no longer references \(key)")
            XCTAssertNotNil(OrbitL10n.message(key, language: .zhHans), "zh-Hans missing for \(key)")
        }
        XCTAssertEqual(WikiRunsCopy.runsAhead(1), "1 run ahead")
        XCTAssertEqual(WikiRunsCopy.runsAhead(3), "3 runs ahead")
        XCTAssertEqual(WikiRunsCopy.waited("{}"), "waited {}")
        XCTAssertEqual(WikiRunsCopy.retryingIn("{}"), "retrying in {}")
        XCTAssertEqual(WikiRunsCopy.callsEnded(3, of: 7), "3 of 7 calls ended")
        XCTAssertEqual(WikiRunsCopy.nextCall(0, waited: "{}"), "next call first in line, waited {}")
        XCTAssertEqual(WikiRunsCopy.nextCall(2, waited: "{}"), "next call 2 ahead, waited {}")
        XCTAssertEqual(WikiRunsCopy.calls(1), "1 call")
        XCTAssertEqual(WikiRunsCopy.calls(1_234), "1,234 calls")
        XCTAssertEqual(WikiRunsCopy.tokens(52_310), "52,310 tokens")
        XCTAssertEqual(WikiRunsCopy.took("{}"), "took {}")
        XCTAssertEqual(WikiRunsCopy.started("{}"), "started {}")
        XCTAssertEqual(WikiRunsCopy.callAhead(0), "Queued · next")
        XCTAssertEqual(WikiRunsCopy.callAhead(2), "Queued · 2 ahead")
        XCTAssertEqual(WikiRunsCopy.retries(1), "1 retry")
        XCTAssertEqual(WikiRunsCopy.retries(2), "2 retries")
        XCTAssertEqual(WikiRunsCopy.callTokens(1_204, 296), "1,204 → 296")
        XCTAssertEqual(WikiRunsCopy.ran("{}"), "ran {}")
        XCTAssertEqual(WikiRunsCopy.foot(7, input: 2_592, output: 607), "7 calls · 2,592 tokens in, 607 out")
        XCTAssertEqual(WikiRunsCopy.showingLast(40), "showing the last 40")
        XCTAssertNotEqual(WikiRunsCopy.foot(7, input: 2_592, output: 607, l10n: zh),
                          WikiRunsCopy.foot(7, input: 2_592, output: 607))
        XCTAssertTrue(lib.contains("model ? `${t('wiki.systemModel')} · ${model}` : t('wiki.systemModel')"), "the model's label drifted")
    }

    /// The settings page's server words are the web's, in `lib/wikiReviewMode.ts`; the status line's reasons are the
    /// web's, in `lib/wikiHealth.ts`.
    func testTheSettingsWordsAndTheReasonsAreTheWebsDeclarations() throws {
        let mode = try web(Self.modeLib)
        try assertDeclared(mode, Self.modeLib, [
            ("WIKI_REPO_FROM", WikiModeCopy.repoFrom),
            ("WIKI_REPO_FROM_NOTE", WikiModeCopy.repoFromNote),
            ("WIKI_MODEL", WikiModeCopy.model),
            ("WIKI_MODEL_NOTE", WikiModeCopy.modelNote),
            ("WIKI_MAINTENANCE_NOTE_SERVER", WikiModeCopy.maintenanceNoteServer),
            ("WIKI_PRIVACY_NOTE", WikiModeCopy.privacyNote),
        ])
        let health = try web(Self.healthLib)
        try assertDeclared(health, Self.healthLib, [
            ("WIKI_REASON_WORKER", WikiHealthCopy.reasonWorker),
            ("WIKI_REASON_UNCONFIGURED", WikiHealthCopy.reasonUnconfigured),
            ("WIKI_REASON_KEY_REFUSED", WikiHealthCopy.reasonKeyRefused),
            ("WIKI_REASON_UNREACHABLE", WikiHealthCopy.reasonUnreachable),
            ("WIKI_REASON_RUNNER_OFFLINE", WikiHealthCopy.reasonRunnerOffline),
            ("WIKI_REASON_RUNNER_UPGRADE", WikiHealthCopy.reasonRunnerUpgrade),
        ])
        // The order the reasons win in is the web's too.
        let reasons = try XCTUnwrap(health.range(of: "export function wikiServerReason(")).lowerBound
        let body = String(health[reasons...].prefix(1_600))
        let order = [OrbitL10n.Wiki.reasonWorker, OrbitL10n.Wiki.reasonUnconfigured, OrbitL10n.Wiki.reasonKeyRefused,
                     OrbitL10n.Wiki.reasonUnreachable, OrbitL10n.Wiki.reasonRunnerOffline, OrbitL10n.Wiki.reasonRunnerUpgrade]
            .map { body.range(of: "reason(t('\($0)')")?.lowerBound }
        XCTAssertFalse(order.contains(nil), "wikiServerReason lost one of its reasons")
        let found = order.compactMap { $0 }
        XCTAssertEqual(found, found.sorted(), "wikiServerReason no longer says the reasons in their order")
        XCTAssertTrue(body.contains("if (!repo || !(health.maintenance.enabled || repo.pending > 0)) return null;"),
                      "the runner's reasons are said while maintenance is on or a read waits")
    }

    // MARK: the contract

    private func contract() throws -> [String: Any] {
        let data = try Data(contentsOf: find(Self.contractPath))
        return try XCTUnwrap(JSONSerialization.jsonObject(with: data) as? [String: Any])
    }

    /// The read's route, limits and fields are the contract's, and every field round-trips through the models.
    func testTheReadsAreTheContracts() throws {
        let jobs = try XCTUnwrap(try contract()["jobs"] as? [String: Any])
        let read = try XCTUnwrap(jobs["read"] as? [String: Any], "contract has no jobs.read")
        XCTAssertEqual(read["route"] as? String, "GET /api/wiki/spaces/:id/jobs")
        let limits = try XCTUnwrap(read["limits"] as? [String: Any])
        XCTAssertEqual(limits["jobs"] as? Int, WikiJobsReadLimits.jobs)
        XCTAssertEqual(limits["callsPerJob"] as? Int, WikiJobsReadLimits.callsPerJob)
        XCTAssertEqual(jobs["kinds"] as? [String], WikiJobKind.contractOrder.map(\.rawValue))
        XCTAssertEqual(jobs["states"] as? [String], WikiJobState.contractOrder.map(\.rawValue))
        let job = WikiJob(id: "j", kind: .verify, state: .running, waitingFor: "repo", priority: 1, attempts: 2,
                          createdAt: "a", updatedAt: "b", startedAt: "c", endedAt: "d", nextAttemptAt: "e", failureKind: "infra",
                          error: "f", ahead: 3, progress: WikiJobProgress(step: "reading", done: 1, total: 2),
                          calls: WikiJobCallCounts(total: 1), nextCall: WikiJob.NextCall(ahead: 0, enqueuedAt: "g"),
                          requests: [WikiJobCall(id: "r", step: "verify", unit: "u", attempt: 1, attempts: 1, state: .queued,
                                                 enqueuedAt: "h", startedAt: "i", endedAt: "k", inputTokens: 1, outputTokens: 2,
                                                 httpStatus: 503, error: "l", errorKind: "retryable", ahead: 4)],
                          repo: WikiJob.Repo(tier: .sessions, reason: "not_found", detail: "m"))
        let encoded = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(job)) as? [String: Any])
        XCTAssertEqual(Set(encoded.keys), Set(try XCTUnwrap(read["job"] as? [String])))
        let call = try XCTUnwrap((encoded["requests"] as? [[String: Any]])?.first)
        XCTAssertEqual(Set(call.keys), Set(try XCTUnwrap(read["request"] as? [String])))
        XCTAssertEqual(try JSONDecoder().decode(WikiJob.self, from: JSONEncoder().encode(job)), job)
        // The executor's read: the mode and whether the server runs this account's wiki.
        let executor = try XCTUnwrap((jobs["executor"] as? [String: Any])?["read"] as? [String: Any])
        let view = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(WikiExecutorView(mode: .server, serverExecutes: true))) as? [String: Any])
        XCTAssertEqual(Set(view.keys), Set(try XCTUnwrap(executor["fields"] as? [String])))
        XCTAssertEqual(WikiExecutorMode.allCases.filter { $0 != .unknown }.map(\.rawValue), (jobs["executor"] as? [String: Any])?["modes"] as? [String])
        // The System model's read: its states, and its fields with the executor beside them.
        let model = try XCTUnwrap((try contract()["systemModel"] as? [String: Any])?["read"] as? [String: Any])
        XCTAssertEqual(model["states"] as? [String], WikiSystemModelState.contractOrder.map(\.rawValue))
        let status = WikiSystemModelStatus(state: .up, model: "m", since: "a", checkedAt: "b", workerSeenAt: "c",
                                           executor: WikiExecutorView(mode: .server, serverExecutes: true))
        let fields = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(status)) as? [String: Any])
        XCTAssertEqual(Set(fields.keys), Set(try XCTUnwrap(model["fields"] as? [String])))
        // A read one release apart: an older control plane sends no executor and no new fields — nothing of the server's.
        let older = try JSONDecoder().decode(WikiSpaceHealth.self, from: Data(#"{"spaceId":"s","entries":3,"maintenance":{"look":"ok","enabled":true}}"#.utf8))
        XCTAssertFalse(older.serverExecutes)
        XCTAssertNil(older.systemModel)
        XCTAssertNil(WikiHealthLogic.serverReason(older))
        let unknown = try JSONDecoder().decode(WikiJob.self, from: Data(#"{"id":"j","kind":"later","state":"paused","createdAt":"a"}"#.utf8))
        XCTAssertEqual([unknown.kind, unknown.state] as [AnyHashable], [WikiJobKind.unknown, WikiJobState.unknown] as [AnyHashable])
        XCTAssertEqual(unknown.calls, WikiJobCallCounts())
    }
}
