import Foundation
import XCTest
@testable import OrbitKit

/// The transcript's words in the reader's language where the English is written elsewhere: spans and ages
/// (`SpanWords`), lines the fold keeps as text (`StoredWords`), the find bar (`FindWords`), the Sandboxes row
/// (`SandboxWords`) and the file viewer's line counter. English is what those writers already say; Chinese is the catalog's.
final class TranscriptWordsTests: XCTestCase {
    private let en = OrbitL10n(.en)
    private let zh = OrbitL10n(.zhHans)

    func testEnglishKeepsEveryWriterOwnWords() {
        for span in ["45s", "12m", "3m 12s", "3m 05s", "2h", "2h 5m", "3d", "3d 4h", "2w", "$1.20", "never"] {
            XCTAssertEqual(en.spanWords(span), span)
        }
        for age in ["just now", "5m ago", "2h ago", "1w ago", "11/30", ""] { XCTAssertEqual(en.agoWords(age), age) }
        for countdown in ["in 27 sec", "in 11 min", "in 2 hr", "in 3 days", "soon"] {
            XCTAssertEqual(en.countdownWords(countdown), countdown)
        }
    }

    func testSpansAndAgesInChinese() {
        XCTAssertEqual(zh.spanWords("45s"), zh.t(OrbitL10n.Sessions.ownerRequestSpanSeconds, ["count": "45"]))
        XCTAssertEqual(zh.spanWords("3m 12s"),
                       zh.t(OrbitL10n.Sessions.transcriptSpanMinutesSeconds, ["minutes": "3", "seconds": "12"]))
        XCTAssertEqual(zh.spanWords("3d 4h"), zh.t(OrbitL10n.Sessions.ownerRequestSpanDaysHours, ["days": "3", "hours": "4"]))
        XCTAssertEqual(zh.spanWords("never"), "never")
        XCTAssertEqual(zh.agoWords("5m ago"),
                       zh.t(OrbitL10n.Sessions.ownerRequestAgo, ["span": .text(zh.spanWords("5m"))]))
        XCTAssertEqual(zh.agoWords("just now"), zh.t(OrbitL10n.Sessions.ownerRequestJustNow))
        XCTAssertEqual(zh.agoWords("11/30"), "11/30", "a date is not an age")
        XCTAssertEqual(zh.countdownWords("in 11 min"), zh.t(OrbitL10n.Sessions.transcriptInMinutes, ["count": "11"]))
    }

    /// Orbit's own lines are drawn in the reader's language; an engine's are its own.
    func testStoredLines() {
        let withheld = OrbitL10n.Sessions.transcriptDiffsWithheld
        for (line, key, args) in [
            (TurnOutcome.endedWithoutReply, OrbitL10n.Sessions.transcriptTurnEndedWithoutReply, [:]),
            (UserBubble.notAnsweredReason, OrbitL10n.Sessions.messageNotAnswered, [:]),
            (RunnerUpdateNow.resumeNote, OrbitL10n.Sessions.transcriptRunnerUpdateResume, [:]),
            (UnsentSend.closedBeforeAnswerReason, OrbitL10n.Sessions.messageAppClosed, [:]),
            (en.t(withheld, ["count": 1]), withheld, ["count": 1]),
            (en.t(withheld, ["count": 12]), withheld, ["count": 12]),
        ] as [(String, String, [String: OrbitL10n.Argument])] {
            XCTAssertEqual(en.storedLine(line), line)
            XCTAssertEqual(zh.storedLine(line), zh.t(key, args))
            XCTAssertNotEqual(zh.storedLine(line), line)
        }
        for own in ["stream disconnected", "Orbit held back the diff of 1 file.", ""] { XCTAssertEqual(zh.storedLine(own), own) }

        let startup = zh.t(OrbitL10n.Sessions.transcriptDiagnosticStartup)
        XCTAssertEqual(zh.diagnosticLabel("Startup"), startup)
        XCTAssertEqual(zh.diagnosticLabel("Startup · mcp · E_TIMEOUT"), startup + " · mcp · E_TIMEOUT")
        XCTAssertEqual(zh.diagnosticLabel("Startups"), "Startups")
        XCTAssertEqual(en.diagnosticLabel("Startup · mcp"), "Startup · mcp")
    }

    func testAnExpiredAttachmentsLine() throws {
        let now = try XCTUnwrap(RelativeTime.parse("2026-12-21T10:00:00Z"))
        let at = "2026-12-02T10:00:00Z"
        XCTAssertEqual(en.expiredLine(at, now: now), EvidenceFiles.expiredLine(at, now: now))
        XCTAssertEqual(en.expiredLine(nil, now: now), "Expired")
        XCTAssertEqual(zh.expiredLine(nil, now: now), zh.t(OrbitL10n.Sessions.transcriptExpired))
        let day = zh.formatDate(try XCTUnwrap(RelativeTime.parse(at)), template: "MMMd")
        XCTAssertEqual(zh.expiredLine(at, now: now), zh.t(OrbitL10n.Sessions.transcriptExpiredOn, ["date": .text(day)]))
    }

    /// In English the find bar says what `SessionFindLogic` does, for every state it can be in.
    func testTheFindBarsWords() {
        for (query, searching, hits, total, capped, cursor) in [
            ("rate", true, 0, 0, false, nil), ("", false, 0, 0, false, nil), ("  ", false, 3, 3, false, 0),
            ("rate", false, 0, 0, false, nil), ("rate", false, 1, 1, false, nil), ("rate", false, 14, 14, false, 2),
            ("rate", false, 200, 312, true, 0), ("rate", false, 200, 312, false, nil),
        ] as [(String, Bool, Int, Int, Bool, Int?)] {
            XCTAssertEqual(en.findStatus(query: query, isSearching: searching, hitsCount: hits, total: total,
                                         totalCapped: capped, cursor: cursor),
                           SessionFindLogic.statusText(query: query, isSearching: searching, hitsCount: hits, total: total,
                                                       totalCapped: capped, cursor: cursor))
            XCTAssertEqual(en.findSummary(hitsCount: hits, total: total, totalCapped: capped),
                           SessionFindLogic.listSummary(hitsCount: hits, total: total, totalCapped: capped))
        }
        for type in ["user", "assistant", "thinking", "error", "tool_result", "tool_use", "", "novel"] {
            XCTAssertEqual(en.findHitLabel(type: type, toolName: nil), SessionFindLogic.hitLabel(type: type, toolName: nil))
            XCTAssertEqual(zh.findHitLabel(type: type, toolName: "Bash"), "Bash")
        }
        XCTAssertEqual(zh.findStatus(query: "rate", isSearching: false, hitsCount: 200, total: 312, totalCapped: true, cursor: 0),
                       "1 / " + zh.t(OrbitL10n.Sessions.transcriptFindCountOf, ["shown": "200", "total": "312+"]))
        XCTAssertEqual(zh.findSummary(hitsCount: 14, total: 14, totalCapped: false),
                       zh.t(OrbitL10n.Sessions.transcriptFindMatches, ["count": 14, "total": "14"]))
        XCTAssertEqual(zh.findHitLabel(type: "user", toolName: nil), zh.t(OrbitL10n.Sessions.lineYou))
    }

    /// In English the Sandboxes row says what `SessionSandbox` does, in every state it can be in.
    func testTheSandboxesRowsWords() throws {
        let now = try XCTUnwrap(RelativeTime.parse("2026-12-21T10:00:00Z"))
        func sandbox(_ state: String, kind: String? = nil, stopReason: String? = nil, purgeReason: String? = nil,
                     purgeAt: String? = nil, purgedAt: String? = nil, stopsAt: String? = nil, disk: String? = nil,
                     position: Int? = nil, queuedAt: String? = nil, runStartedAt: String? = nil) -> SessionSandbox {
            SessionSandbox(id: "\(state)-\(kind ?? "")-\(stopReason ?? "")-\(purgedAt ?? "")-\(stopsAt ?? "")", state: state, kind: kind,
                           createdAt: "2026-12-21T09:00:00Z", imageRef: "docker.io/library/ubuntu:24.04", stopReason: stopReason,
                           purgeReason: purgeReason, purgeAt: purgeAt, purgedAt: purgedAt, stopsAt: stopsAt, diskUsedBytes: disk,
                           diskGiB: 10, queuePosition: position, queuedAt: queuedAt, runStartedAt: runStartedAt)
        }
        let deleted = "2026-12-21T08:00:00Z"
        let rows = [
            sandbox("RUNNING", stopsAt: "2026-12-21T11:50:00Z", disk: "1288490189", runStartedAt: "2026-12-21T09:10:00Z"),
            sandbox("RUNNING", stopsAt: "2026-12-21T10:00:20Z"), sandbox("QUEUED", position: 2, queuedAt: "2026-12-21T09:40:00Z"),
            sandbox("PROVISIONING"), sandbox("SEEDING"), sandbox("STOPPING"),
            sandbox("STOPPED", stopReason: "IDLE", purgeAt: "2027-01-20T09:00:00Z"), sandbox("STOPPED", stopReason: "NEWER_REASON"),
            sandbox("CANCELLED"), sandbox("FAILED"), sandbox("NEWER_STATE"),
            sandbox("PURGED", purgeReason: "OWNER", purgedAt: "2026-12-21T09:55:00Z"), sandbox("PURGED", purgedAt: "2026-12-21T09:59:57Z"),
            sandbox("PURGED"), sandbox("STOPPING", kind: "WINDOWS"), sandbox("PURGED", kind: "WINDOWS", purgedAt: deleted),
            sandbox("PURGED", kind: "WINDOWS", stopReason: "TTL", purgedAt: deleted), sandbox("PURGED", kind: "ANDROID", purgedAt: deleted),
            sandbox("RUNNING", kind: "ANDROID", stopsAt: "2026-12-21T11:00:00Z"),
        ]
        for row in rows {
            XCTAssertEqual(en.sandboxState(row, now: now), row.stateLine(now: now))
            XCTAssertEqual(en.sandboxDisk(row), row.diskLine)
            XCTAssertEqual(en.sandboxTime(row, now: now), row.timeLine(now: now))
            XCTAssertEqual(en.sandboxStopQuestion(row), row.stopMessage)
            XCTAssertEqual(en.sandboxDeletionDetail(row), row.deletionDetail)
            XCTAssertNotEqual(zh.sandboxStopQuestion(row), row.stopMessage)
            if row.state != "NEWER_STATE" { XCTAssertNotEqual(zh.sandboxState(row, now: now), row.stateLine(now: now)) }
            if let time = row.timeLine(now: now) { XCTAssertNotEqual(zh.sandboxTime(row, now: now), time) }
            XCTAssertEqual(zh.sandboxDeletionDetail(row) == nil, row.deletionDetail == nil)
        }
        for list in [rows, rows.filter { $0.state == "QUEUED" }, rows.filter { $0.state == "RUNNING" }, rows.filter(\.deleted)] {
            let fold = try XCTUnwrap(SessionSandbox.fold(list))
            XCTAssertEqual(en.sandboxRow(fold), fold)
            let said = zh.sandboxRow(fold)
            XCTAssertEqual(said.label, zh.t(OrbitL10n.Sessions.transcriptSandboxes))
            XCTAssertNotEqual(said.accessibilityLabel, fold.accessibilityLabel)
            XCTAssertEqual(said.countParts.map(\.kind), fold.countParts.map(\.kind))
            if let line = fold.countLine { XCTAssertNotEqual(said.countLine, line) }
        }
    }

    func testTheFileViewersLineCounter() {
        XCTAssertEqual(MonospaceLineIndex.headerLabel(lineCount: 678, activeLine: 248, isScrolledOrScrubbing: true, l10n: zh),
                       zh.t(OrbitL10n.Sessions.transcriptLineOf, ["line": "248", "total": "678"]))
        XCTAssertEqual(MonospaceLineIndex.headerLabel(lineCount: 678, activeLine: nil, isScrolledOrScrubbing: false, l10n: zh),
                       zh.t(OrbitL10n.Sessions.transcriptLineCount, ["count": 678, "total": "678"]))
        XCTAssertEqual(MonospaceLineIndex.scrubHUDLabel(line: 248, lineCount: 678, l10n: zh),
                       zh.t(OrbitL10n.Sessions.transcriptLineHud, ["line": "248", "total": "678"]))
    }
}
