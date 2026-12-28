import Foundation
import XCTest
@testable import OrbitKit

/// The "this run never started" card says the same words as the surfaces that already say them.
///
/// Two of its three vocabularies live outside Swift and cannot be imported from here, so this test
/// reads the files themselves:
///
/// - the next step for a refused run is `dispatchRefusalNextStep`
///   (`src/shared/src/source-refusal.ts`), the sentence the task's comment and the
///   coordinator's message give — `SessionRunStart.nextStep` is a port of it and every ported
///   sentence is looked up here;
/// - the claim sentences a machine-side card quotes are `src/apiserver/src/runner-api/runner-provider-support.ts`,
///   and they are fed to the card AS THEY ARE WRITTEN THERE, so the recognition is asserted against
///   the server's own spelling rather than a paraphrase of it;
/// - the runner-offline label is web's `WorkspaceView.tsx`, which `SessionStatusGlyph` holds too.
///
/// A missing counterpart is a FAILURE, never an `XCTSkip`.
final class SessionRunStartCopyParityTests: XCTestCase {

    private static let refusal = "src/shared/src/source-refusal.ts"
    private static let sourceContract = "src/shared/src/source.ts"
    private static let providerSupport = "src/apiserver/src/runner-api/runner-provider-support.ts"
    private static let workspace = "src/web/src/components/WorkspaceView.tsx"
    private static let sessionState = "src/web/src/lib/sessionState.ts"

    private struct Missing: Error, CustomStringConvertible {
        let file: String
        var description: String {
            "\(file) was not found above this test file. The native card is one half of a pair; if the "
                + "other half moved, move this check with it rather than deleting it."
        }
    }

    /// The source with string concatenations joined, JSX's escaped apostrophe read as one, and every
    /// run of whitespace as a single space — the same reading the other parity tests do.
    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
                    .replacingOccurrences(of: "['`]\\s*\\+\\s*['`]", with: "", options: .regularExpression)
                    .replacingOccurrences(of: "&apos;", with: "'")
                    .replacingOccurrences(of: "\\s+", with: " ", options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(file: relative)
    }

    private func assertSays(_ said: String, _ literal: String, in file: String, line: UInt = #line) {
        XCTAssertTrue(said.contains(literal), "\(file) no longer says \(literal)", line: line)
    }

    /// Every sentence `nextStep` prints is the catalog key the server's `dispatchRefusalNextStep`
    /// renders for the same `fixAction`: the server's file is read for the key, and this port is
    /// rendered in both languages against the catalog's text for it.
    func testTheNextStepIsTheServersOwnSentence() throws {
        let server = try source(Self.refusal)
        let en = OrbitL10n(.en)
        let zh = OrbitL10n(.zhHans)
        typealias P = OrbitL10n.Projects

        // Every action whose next step is one key, with the case the server switches on beside it.
        let plain: [(String, String, String)] = [
            ("RESTORE_COMMIT", "taskRefusalRestoreCommit", P.taskRefusalRestoreCommit),
            ("ENABLE_ISOLATION", "taskRefusalEnableIsolation", P.taskRefusalEnableIsolation),
            ("FIX_RUNNER_CHECKOUT", "taskRefusalRunnerCheckout", P.taskRefusalRunnerCheckout),
            ("RETRY_OR_FIX_CREDENTIALS", "taskRefusalCredentials", P.taskRefusalCredentials),
            ("CLONE_WORKSPACE_REPO", "taskRefusalCloneRepo", P.taskRefusalCloneRepo),
            ("FIX_WORKSPACE_REMOTE", "taskRefusalFixRemote", P.taskRefusalFixRemote),
            ("BIND_CODEBASE", "taskRefusalBindCodebase", P.taskRefusalBindCodebase),
            ("FIX_WORKSPACE_REPO", "taskRefusalFixRepo", P.taskRefusalFixRepo),
            ("UPGRADE_RUNNER", "taskRefusalUpgradeRunner", P.taskRefusalUpgradeRunner),
            ("START_NEW_RUN", "taskRefusalNewRun", P.taskRefusalNewRun),
            ("FIX_CODEBASE_CONFIG", "taskRefusalFixConfig", P.taskRefusalFixConfig),
            ("ASSIGN_ON_FORK_RUNNER", "taskRefusalForkRunner", P.taskRefusalForkRunner),
            ("FORK_OUTSIDE_PROJECT", "taskRefusalForkOutside", P.taskRefusalForkOutside),
        ]
        for (action, name, key) in plain {
            assertSays(server, "case '\(action)': return t('projects.\(name)');", in: Self.refusal)
            XCTAssertEqual(SessionRunStart.nextStep(fixAction: action, ref: nil), en.t(key), action)
            XCTAssertEqual(SessionRunStart.nextStep(fixAction: action, ref: nil, l10n: zh), zh.t(key), action)
        }
        // Anything else: a plain-language fallback that never exposes internal action names.
        assertSays(server, "default: return t('projects.taskRefusalDefault');", in: Self.refusal)
        XCTAssertEqual(SessionRunStart.nextStep(fixAction: "SOMETHING_NEW", ref: nil),
                       "Check the refusal details above, fix the repository or workspace setup, then start it. "
                        + "Until then, a new start meets the same refusal.")
        XCTAssertEqual(SessionRunStart.nextStep(fixAction: "SOMETHING_NEW", ref: nil, l10n: zh),
                       "请查看上方的拒绝详情，修正仓库或工作区设置，然后再启动。在此之前，重新启动仍会被同样拒绝。")

        // SYNC_INTEGRATION_LINE — the line named by its branch, or the unnamed line.
        assertSays(server, "return t('projects.taskRefusalSyncLine', { line: refusal.ref "
                    + "? t('projects.taskRefusalLineNamed', { ref: branchName(refusal.ref) }) "
                    + ": t('projects.taskRefusalLineUnnamed'), });", in: Self.refusal)
        let sync = SessionRunStart.nextStep(fixAction: "SYNC_INTEGRATION_LINE", ref: "refs/heads/project/p")
        XCTAssertTrue(sync.hasPrefix("The dependency has landed — what is missing is its landed commit on "
                                     + "the integration line project/p: the dependency's work reached upstream"), sync)
        XCTAssertTrue(sync.hasSuffix("it begins from the same tip and asks for the same commits."), sync)
        XCTAssertTrue(SessionRunStart.nextStep(fixAction: "SYNC_INTEGRATION_LINE", ref: nil)
            .contains("landed commit on the line this run starts from: "))
        XCTAssertTrue(SessionRunStart.nextStep(fixAction: "SYNC_INTEGRATION_LINE", ref: "refs/heads/project/p", l10n: zh)
            .hasPrefix("依赖任务已合入，但集成分支 project/p上还没有它合入的 commit"))

        // FIX_REF — the ref quoted when there is one, the server's fallback wording when not.
        assertSays(server, "return refusal.ref ? t('projects.taskRefusalFixRef', { ref: refusal.ref }) "
                    + ": t('projects.taskRefusalFixRefUnnamed');", in: Self.refusal)
        XCTAssertTrue(SessionRunStart.nextStep(fixAction: "FIX_REF", ref: "refs/heads/project/p")
            .hasPrefix("The repository had no `refs/heads/project/p` when it was resolved: "))
        XCTAssertTrue(SessionRunStart.nextStep(fixAction: "FIX_REF", ref: nil)
            .hasPrefix("The repository had no ref for this run to start from when it was resolved: "))
        XCTAssertTrue(SessionRunStart.nextStep(fixAction: "FIX_REF", ref: nil)
            .hasSuffix("Until then, a new start meets the same refusal."))
        XCTAssertTrue(SessionRunStart.nextStep(fixAction: "FIX_REF", ref: "refs/heads/project/p", l10n: zh)
            .hasPrefix("解析时仓库中没有 `refs/heads/project/p`"))
    }

    /// The machine-side sentences the card recognizes, taken from the server's file and handed to
    /// the card as they are written. A server that rewords one of these breaks this test rather
    /// than silently leaving a stalled run with no card.
    func testTheClaimSentencesTheCardReadsAreTheServersOwn() throws {
        let server = try source(Self.providerSupport)
        for sentence in ["OpenCode requires Orbit runner 0.1.82 or newer; update this runner first",
                         "Antigravity requires a newer Orbit runner; update this runner first",
                         "DeepSeek Harness requires a newer Orbit runner with dsh support; update this runner first"] {
            assertSays(server, sentence, in: Self.providerSupport)
            // Antigravity's and Harness's have a card of their own; OpenCode's does not, and is the
            // one this card draws. Whichever it is, the sentence is recognized rather than ignored.
            let card = SessionRunStart.card(for: session(error: sentence), runnerName: "machine",
                                            runnerVersion: "0.1.120")
            if sentence.hasPrefix("OpenCode") {
                let drawn = try XCTUnwrap(card, "the server's own OpenCode sentence drew no card")
                XCTAssertEqual(drawn.why, "Waiting for a newer runner")
                XCTAssertTrue(drawn.body.contains("OpenCode needs 0.1.82 or newer."))
            } else {
                XCTAssertNil(card, "an engine with its own card was claimed by this one too")
            }
        }
    }

    /// The runner's not-installed sentence, as the runner writes it (`src/runner-go/engineinstall.go`).
    func testTheRunnersInstallSentenceIsRecognized() throws {
        let runner = "OpenCode isn't installed on this runner and installing it failed (exit status 1) "
            + "— run `orbit doctor` on that machine. Tried:  npm install -g opencode-ai"
        let card = try XCTUnwrap(SessionRunStart.card(for: session(error: runner), runnerName: "machine"))
        XCTAssertEqual(card.why, "OpenCode isn't installed on machine")
    }

    /// The word for a run the machine stopped reporting under, in the web file it comes from. The
    /// text check itself lives in `sessionFailedOffline` (sessionState.ts) since the failure
    /// classes: only a control plane too old to send `failureReason` reads the error's text.
    func testTheOfflineLabelIsWebs() throws {
        let web = try source(Self.workspace)
        assertSays(web, "t('sessions.consoleDisconnectedTip')", in: Self.workspace)
        let state = try source(Self.sessionState)
        assertSays(state, "includes('offline')", in: Self.sessionState)
        assertSays(state, "failureReason === undefined", in: Self.sessionState)
        XCTAssertEqual(SessionStatusGlyph.offlineLabel, "Disconnected — runner went offline")
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Sessions.consoleDisconnectedTip), SessionStatusGlyph.offlineLabel)
        XCTAssertNotEqual(OrbitL10n(.zhHans).t(OrbitL10n.Sessions.consoleDisconnectedTip), SessionStatusGlyph.offlineLabel)
        let card = try XCTUnwrap(SessionRunStart.card(for: session(error: "runner offline")))
        XCTAssertEqual(card.lines, [SessionStatusGlyph.offlineLabel])
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(try XCTUnwrap(SessionRunStart.card(for: session(error: "runner offline"), l10n: zh)).lines,
                       [zh.t(OrbitL10n.Sessions.consoleDisconnectedTip)])
    }

    /// The install advice is the app's existing sentence for this failure, character for character,
    /// so an engine that is missing gives one answer wherever it is drawn.
    func testTheInstallAdviceIsTheAppsOwn() {
        let existing = DshRuntime.Repair.notInstalled.detail
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Sessions.transcriptInstallFromMachines), existing)
        XCTAssertEqual(EngineAuth.antigravityBody(.notInstalled, runnerName: nil, runnerVersion: nil), existing)
        XCTAssertEqual(EngineAuth.antigravityTitle(.updateRunner, runnerName: nil),
                       "Waiting for a newer runner")
    }

    func testSourceFixActionsMatchSharedTable() throws {
        let shared = try source(Self.sourceContract)
        let start = try XCTUnwrap(shared.range(of: "export const SOURCE_FIX_ACTIONS"))
        let open = try XCTUnwrap(shared.range(of: "= {", range: start.upperBound..<shared.endIndex))
        let close = try XCTUnwrap(shared.range(of: "};", range: open.upperBound..<shared.endIndex))
        let body = String(shared[open.upperBound..<close.lowerBound])
        let regex = try NSRegularExpression(pattern: "([A-Z_]+):\\s*'([A-Z_]+)'")
        var parsed: [String: String] = [:]
        for match in regex.matches(in: body, range: NSRange(body.startIndex..., in: body)) {
            if let k = Range(match.range(at: 1), in: body),
               let v = Range(match.range(at: 2), in: body) {
                parsed[String(body[k])] = String(body[v])
            }
        }
        XCTAssertFalse(parsed.isEmpty)
        XCTAssertEqual(SessionRunStart.sourceFixActions, parsed)
    }

    private func session(error: String?) -> Session {
        Session(id: "s", title: "t", status: .failed, agentId: nil, assignedRunnerId: nil,
                pendingApprovals: nil, branch: nil, updatedAt: nil, error: error)
    }
}
