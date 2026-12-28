import Foundation
import XCTest
@testable import OrbitKit

/// The Job card says what the web's says, by the same `sessions.*` catalog keys
/// (`src/web/src/lib/bgJobCard.ts`, `components/JobCard.tsx`). The two share no compiler, so this is what
/// holds them together; a missing web half is a failure, never a skip.
final class BgJobCardCopyParityTests: XCTestCase {
    private static let webLib = "src/web/src/lib/bgJobCard.ts"
    private static let webCard = "src/web/src/components/JobCard.tsx"
    private static let webOutput = "src/web/src/lib/jobOutput.ts"
    private static let webTray = "src/web/src/components/BackgroundShellsTray.tsx"
    private static let webTranscript = "src/web/src/components/Transcript.tsx"
    private static let webWorkspace = "src/web/src/components/WorkspaceView.tsx"
    private static let swiftCopy = "src/macos/OrbitKit/Sources/OrbitKit/Transcript/BgJobCard.swift"
    private static let swiftCard = "src/macos/OrbitApp/Sources/OrbitApp/Views/Console/JobCardView.swift"

    private struct Missing: Error, CustomStringConvertible {
        let what: String
        var description: String {
            "\(what) was not found. If it moved, point this check at its new home rather than deleting it."
        }
    }

    private func source(_ relative: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let url = dir.appendingPathComponent(relative)
            if FileManager.default.fileExists(atPath: url.path) {
                // Literals put back together where TypeScript wrapped them.
                return try String(contentsOf: url, encoding: .utf8)
                    .replacingOccurrences(of: "['\"`]\\s*\\+\\s*['\"`]", with: "", options: .regularExpression)
            }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(what: relative)
    }

    private func section(_ text: String, from: String, to: String) throws -> String {
        guard let start = text.range(of: from), let end = text.range(of: to, range: start.upperBound..<text.endIndex) else {
            throw Missing(what: "\(from) … \(to)")
        }
        return String(text[start.lowerBound..<end.lowerBound])
    }

    private func assertHas(_ text: String, _ value: String, _ file: String, line: UInt = #line) {
        XCTAssertTrue(text.contains(value), "\(file) no longer has \(value.debugDescription)", line: line)
    }

    func testTheToolAndTheReceiptAreReadTheSame() throws {
        let lib = try source(Self.webLib)
        assertHas(lib, "export const BG_RUN_TOOL = '\(BgJobCard.toolName)';", Self.webLib)
        assertHas(lib, "name === 'Bash' &&", Self.webLib)
        assertHas(lib, "id.startsWith('bgj_') &&", Self.webLib)
        assertHas(lib, "(input as Record<string, unknown>).run_in_background === true", Self.webLib)
    }

    /// R3: who stopped a killed job, one line per reason, by the same key.
    func testWhoStoppedAJobIsSaidByTheSameKeys() throws {
        let killed = try section(try source(Self.webLib), from: "export function killedByLine(", to: "\n}")
        let zh = OrbitL10n(.zhHans)
        for (reason, name, key, english) in [
            ("requested", "transcriptJobKilledByAgent", OrbitL10n.Sessions.transcriptJobKilledByAgent, "Killed by the agent."),
            ("stop", "transcriptJobKilledByOwner", OrbitL10n.Sessions.transcriptJobKilledByOwner,
             "The person who owns this session stopped it from the app."),
            ("runner_shutdown", "transcriptJobKilledWithRunner", OrbitL10n.Sessions.transcriptJobKilledWithRunner,
             "The runner process hosting it stopped — a restart or a self-update — and the job was killed with it."),
            ("session_cancelled", "transcriptJobKilledWithSession", OrbitL10n.Sessions.transcriptJobKilledWithSession,
             "The session was cancelled, or handed to another runner process, and the job was killed with it."),
            ("not_allowed", "transcriptJobNotAllowed", OrbitL10n.Sessions.transcriptJobNotAllowed,
             "It never ran: this session's permission mode asked the owner first, and they did not allow it."),
        ] {
            XCTAssertNotNil(killed.range(of: "case '\(reason)':\\s*return t\\('sessions\\.\(name)'\\);", options: .regularExpression),
                            "\(Self.webLib) no longer says sessions.\(name) for \(reason)")
            XCTAssertEqual(BgJobCard.killedBy(reason), english)
            XCTAssertEqual(BgJobCard.killedBy(reason, l10n: zh), zh.t(key))
            XCTAssertNotEqual(BgJobCard.killedBy(reason, l10n: zh), english)
        }
        assertHas(killed, "case 'stopped_by_owner':", Self.webLib)
        XCTAssertEqual(BgJobCard.killedBy("stopped_by_owner"), BgJobCard.killedBy("stop"))
    }

    func testTheCardsWordsAreTheWebCardsKeys() throws {
        let card = try source(Self.webCard)
        let output = try source(Self.webOutput)
        let swift = try source(Self.swiftCopy) + source(Self.swiftCard)
        for key in ["transcriptJobShowFull", "transcriptJobShowAll", "transcriptJobWoke", "transcriptWhatAgentRead",
                    "transcriptJobStopTitle", "transcriptStop", "transcriptJobQuiet", "transcriptJobExit",
                    "transcriptJobKilled", "transcriptJobNewOutput", "transcriptJobStarted", "transcriptJobRan",
                    "transcriptOnPlace", "subagentReadAt"] {
            // How long it ran is said under the output, by the line the Background list shares.
            let ran = key == "transcriptJobRan"
            assertHas(ran ? output : card, "'sessions.\(key)'", ran ? Self.webOutput : Self.webCard)
            XCTAssertTrue(swift.contains("OrbitL10n.Sessions.\(key)"), "the native card no longer says sessions.\(key)")
        }
        // Each wake's row: when, what, and when the agent read it.
        let row = try section(card, from: "function WakeRow(", to: "\n}")
        for key in ["transcriptJobNewOutput", "transcriptJobKilled", "transcriptJobExit", "subagentReadAt"] {
            assertHas(row, "'sessions.\(key)'", Self.webCard)
        }
        assertHas(row, ".join(' · ')", Self.webCard)

        XCTAssertEqual(BgJobCard.showAll(214), "Show all 214 lines")
        XCTAssertEqual(BgJobCard.wokeHead(1), "Woke the agent 1 time")
        XCTAssertEqual(BgJobCard.wokeHead(3), "Woke the agent 3 times")
        XCTAssertEqual(BgJobCard.quiet(600_000), "quiet 10m")
        XCTAssertEqual(BgJobCard.exit(1), "exit 1")
        XCTAssertEqual([BgJobCard.stop, BgJobCard.stopConfirm], ["Stop", "Stop this job?"])
        XCTAssertEqual(BgJobCard.meta(jobId: "bgj_1", kind: "job", startedAt: nil, ranFor: "3s", where: "ws"),
                       "bgj_1 · job · ran 3s · on ws")

        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(BgJobCard.showAll(214, l10n: zh), zh.t(OrbitL10n.Sessions.transcriptJobShowAll, ["count": .text("214")]))
        XCTAssertNotEqual(BgJobCard.showAll(214, l10n: zh), BgJobCard.showAll(214))
        XCTAssertNotEqual(BgJobCard.quiet(600_000, l10n: zh), BgJobCard.quiet(600_000))
        XCTAssertNotEqual(BgJobCard.wokeHead(3, l10n: zh), BgJobCard.wokeHead(3))
    }

    /// R4: no word "Job" in the header; the kind chip and the elapsed time move to a second line at phone width.
    func testTheHeaderIsTheWebsHeader() throws {
        let card = try source(Self.webCard)
        let header = try section(card, from: "<div className=\"chat-tool-row\"", to: "</div>")
        XCTAssertFalse(header.contains(">Job<"), "\(Self.webCard) puts the word Job in the header again")
        assertHas(header, "{!phone && kindChip}", Self.webCard)
        assertHas(card, "<div className=\"chat-job-sub\">", Self.webCard)
        assertHas(card, "typeof input?.kind === 'string' && input.kind ? input.kind : 'job'", Self.webCard)
    }

    /// Only the folded card's last lines turn red on a failure; the opened output keeps output's own
    /// colour, and the killed line is the card's second-level size and grey (web `.job-out-lines`,
    /// `.chat-job-ending`).
    func testTheOpenedOutputIsNeverRedAndTheKilledLineIsSecondLevel() throws {
        let css = try source("src/web/src/index.css")
        let output = try section(css, from: "\n.job-out-lines {", to: "}")
        XCTAssertFalse(output.contains("--error"), "web's opened output turned red")
        let ending = try section(css, from: ".chat-job-ending {", to: "}")
        assertHas(ending, "font-size: 12px;", "src/web/src/index.css")
        let view = try source("src/macos/OrbitApp/Sources/OrbitApp/Views/Console/JobCardView.swift")
        let detail = try section(view, from: "private func detail(", to: "private var wakeBlock")
        XCTAssertFalse(detail.contains("Color.red"), "the opened output is drawn red again")
        XCTAssertFalse(detail.contains(".orbitSubtext"), "the killed line is larger than the card's other lines")
        let killed = try section(view, from: "case .killedBy(let line):", to: "case .ending")
        XCTAssertTrue(killed.contains(".font(.orbitLabel).foregroundStyle(.secondary)"),
                      "the folded killed line left the card's second-level size and grey")
    }

    /// R2: the route's pace and the opened card's line count.
    func testThePaceAndTheLineCountsAreTheWebs() throws {
        let card = try source(Self.webCard)
        assertHas(card, "export const TAIL_PACE_MS = \(Int(BgJobCard.tailPaceSeconds))_000;", Self.webCard)
        assertHas(card, "export const TAIL_RETRY_MS = \(Int(BgJobCard.tailRetrySeconds))_000;", Self.webCard)
        assertHas(card, "const OPEN_LINES = \(BgJobCard.openLines);", Self.webCard)
        assertHas(card, "if (err.status === 404) return 'gone';", Self.webCard)
        assertHas(card, "if (err.status === 409) return 'old';", Self.webCard)
        assertHas(card, "if (why === 'gone' || why === 'old') return;", Self.webCard)
        assertHas(card, "lastLines(output, running ? 1 : 2)", Self.webCard)
        let lib = try source(Self.webLib)
        let elapsed = try section(lib, from: "export function elapsedText(", to: "\n}")
        assertHas(elapsed, "if (minutes >= 20) return `${minutes}m`;", Self.webLib)
        assertHas(elapsed, "if (hours > 0) return `${hours}h ${minutes}m`;", Self.webLib)
    }

    /// Board C1 and E1: a job's wake draws no line and no queued-tail row; a wakeup still does.
    func testTheWakeTurnAndTheQueuedTailFollowTheWeb() throws {
        let lib = try source(Self.webLib)
        let only = try section(lib, from: "export function wakeupsOnly(", to: "\n}")
        assertHas(only, "if (!wake || wake.wakeups.length === 0) return null;", Self.webLib)
        let queued = try section(lib, from: "export function queuedJobWake(", to: "\n}")
        assertHas(queued, "alone: wake.wakeups.length === 0 && !subagent && !workflow,", Self.webLib)
        let workspace = try source(Self.webWorkspace)
        assertHas(workspace, "!(!turn.sessionMessage && queuedJobWake(turn.content)?.alone)", Self.webWorkspace)
        assertHas(workspace, "if (turn.sessionMessage || turn.placement === 'steer') continue;", Self.webWorkspace)
        let transcript = try source(Self.webTranscript)
        assertHas(transcript, "node.name !== BG_RUN_TOOL &&", Self.webTranscript)
    }

    /// R1 and R3 in the Background list: an opened job row finds its card (Go to card, since d98037848d); Stop only
    /// on a running stoppable job.
    func testTheBackgroundListFollowsTheWeb() throws {
        let tray = try source(Self.webTray)
        assertHas(tray, "const card = expanded && shell.kind === 'job' ? jobCardOf(shell.shellId) : null;", Self.webTray)
        assertHas(tray, "sessionId && s.kind === 'job' && s.status === 'running' && s.stoppable", Self.webTray)
        assertHas(tray, "title={t('\(OrbitL10n.Sessions.transcriptJobStopTitle)')}", Self.webTray)
    }
}
