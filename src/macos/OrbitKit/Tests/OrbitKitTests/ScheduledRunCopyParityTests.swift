import Foundation
import XCTest
@testable import OrbitKit

/// The two clients read one `scheduledRun` payload the same way and say the same words about it,
/// and this is the tripwire that keeps them doing it.
///
/// `ScheduledRunCard.swift` is a hand-copy of the browser's reading of the payload
/// (`lib/scheduledRunOpening.ts`) and of the card's words (`SCHEDULED_RUN_COPY` there, plus the few
/// words `ScheduledRunCard.tsx` writes inline). The Swift client and the browser bundle share no
/// compiler, so a sentence reworded at one end would simply never appear at the other.
///
/// Shaped after `TaskStartCopyParityTests`, including the part that matters most: a missing
/// counterpart is a FAILURE and never an `XCTSkip`.
final class ScheduledRunCopyParityTests: XCTestCase {

    private static let webLib = "src/web/src/lib/scheduledRunOpening.ts"
    private static let webCard = "src/web/src/components/ScheduledRunCard.tsx"
    private static let shared = "src/shared/src/scheduled-run-card.ts"

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case missing(String)
        case notDeclared(what: String, file: String)

        var description: String {
            switch self {
            case .noRepo:
                return "\(ScheduledRunCopyParityTests.webLib) was not found above this test file. "
                    + "OrbitKit's scheduled-run card is one half of a pair; if the web half moved, "
                    + "move this check with it rather than deleting it."
            case .missing(let path):
                return "\(path) was not found. Either it moved — then point this check at its new "
                    + "home — or it is gone, and this client is now mirroring something that no "
                    + "longer exists."
            case .notDeclared(let what, let file):
                return "\(what) was not found in \(file). Either it was renamed — then rename it here "
                    + "too, which is what this check is for — or it is gone."
            }
        }
    }

    /// The repo root, found by walking up from this file until the web's reader is under foot.
    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.webLib).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        // Deliberately a failure and not an `XCTSkip`, for the reason in the type's note above.
        throw ParityError.noRepo
    }

    /// A web source with its string literals put back together — where TypeScript wraps a sentence
    /// is a formatting decision, the words are the contract.
    private func flat(_ relative: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relative)
        guard FileManager.default.fileExists(atPath: url.path) else {
            throw ParityError.missing(relative)
        }
        return try String(contentsOf: url, encoding: .utf8)
            .replacingOccurrences(of: "['\"`]\\s*\\+\\s*['\"`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*(['\"`])", with: "= $1", options: .regularExpression)
    }

    private func captures(_ source: String, _ pattern: String) throws -> [String] {
        let re = try NSRegularExpression(pattern: pattern)
        return re.matches(in: source, range: NSRange(source.startIndex..., in: source)).compactMap {
            guard $0.numberOfRanges > 1, let range = Range($0.range(at: 1), in: source) else { return nil }
            return String(source[range])
        }
    }

    private func section(_ source: String, from: String, to: String, _ file: String) throws -> String {
        guard let start = source.range(of: from),
              let end = source.range(of: to, range: start.upperBound..<source.endIndex) else {
            throw ParityError.notDeclared(what: "\(from) … \(to)", file: file)
        }
        return String(source[start.lowerBound..<end.lowerBound])
    }

    /// A `key: 'value'` entry of the copy object, anchored on its key — not on the sentence, which a
    /// comment alone could satisfy.
    private func assertEntry(_ source: String, _ key: String, _ value: String, line: UInt = #line) {
        let quoted = "'\(value.replacingOccurrences(of: "'", with: "\\'"))'"
        XCTAssertTrue(source.contains("\(key): \(quoted)"),
                      "\(key) drifted: \(Self.webLib) no longer declares it as \(quoted)",
                      file: #filePath, line: line)
    }

    // MARK: the payload

    func testEveryFieldOfTheCardIsCalledWhatSharedCallsIt() throws {
        let shared = try flat(Self.shared)
        let body = try section(shared, from: "export interface ScheduledRunCard {", to: "\n}", Self.shared)
        let theirs = try captures(body, "(?m)^  (\\w+):")
        let mine = Mirror(reflecting: ScheduledRunCard(runNumber: 1, title: "x")).children.compactMap(\.label)

        XCTAssertFalse(theirs.isEmpty, "no field of the interface was captured — the check is asleep")
        XCTAssertEqual(mine, theirs, "ScheduledRunCard's fields drifted — first is this client's (in "
                           + "declaration order), second is the interface in \(Self.shared).")
    }

    func testAReportedKeyIsCalledWhatSharedCallsIt() throws {
        let shared = try flat(Self.shared)
        let body = try section(shared, from: "export interface ScheduledRunReportedKey {", to: "\n}", Self.shared)
        let theirs = try captures(body, "(?m)^  (\\w+):")
        let mine = Mirror(reflecting: ScheduledRunCard.ReportedKey(key: "k")).children.compactMap(\.label)
        XCTAssertEqual(mine, theirs, "ScheduledRunReportedKey's fields drifted")
    }

    func testTheEnumsAreSpelledTheSameOnBothEnds() throws {
        let shared = try flat(Self.shared)
        XCTAssertTrue(shared.contains("trigger: 'SCHEDULED' | 'CONDITION'"),
                      "Trigger's cases drifted")
        XCTAssertEqual(ScheduledRunCard.Trigger.scheduled.rawValue, "SCHEDULED")
        XCTAssertEqual(ScheduledRunCard.Trigger.condition.rawValue, "CONDITION")
        XCTAssertTrue(shared.contains("state: 'NO_CHANGE' | 'CHANGED' | 'FAILED'"),
                      "LastRunState's cases drifted")
        XCTAssertEqual([ScheduledRunCard.LastRunState.noChange, .changed, .failed].map(\.rawValue),
                       ["NO_CHANGE", "CHANGED", "FAILED"])
        XCTAssertTrue(shared.contains("accessLevel: 'CHECK_ONLY' | 'OPEN_PR' | 'LAND'"),
                      "AccessLevel's cases drifted")
        XCTAssertEqual([ScheduledRunCard.AccessLevel.checkOnly, .openPR, .land].map(\.rawValue),
                       ["CHECK_ONLY", "OPEN_PR", "LAND"])
    }

    /// The web reader's three checks make a payload a card at all; this end requires the same three.
    func testTheReaderRequiresTheSameThreeFields() throws {
        let web = try flat(Self.webLib)
        XCTAssertTrue(web.contains("typeof card.runNumber === 'number'"))
        XCTAssertTrue(web.contains("typeof card.title === 'string'"))
        XCTAssertTrue(web.contains("Array.isArray(card.reported)"))
        XCTAssertNil(ScheduledRunCard.parse(.object(["scheduledRun": .object([
            "title": .string("x"), "reported": .array([])])])), "no runNumber")
        XCTAssertNil(ScheduledRunCard.parse(.object(["scheduledRun": .object([
            "runNumber": .int(1), "reported": .array([])])])), "no title")
        XCTAssertNil(ScheduledRunCard.parse(.object(["scheduledRun": .object([
            "runNumber": .int(1), "title": .string("x")])])), "no reported")
    }

    // MARK: the words

    func testTheCardsWordsAreTheWebsWords() throws {
        let web = try flat(Self.webLib)
        assertEntry(web, "label", ScheduledRunCardCopy.label)
        assertEntry(web, "firedLabel", ScheduledRunCardCopy.firedLabel)
        assertEntry(web, "run", ScheduledRunCardCopy.runKey)
        assertEntry(web, "asked", ScheduledRunCardCopy.askedKey)
        assertEntry(web, "heldReading", ScheduledRunCardCopy.heldReading)
        assertEntry(web, "more", ScheduledRunCardCopy.moreKey)
        assertEntry(web, "firedBecause", ScheduledRunCardCopy.firedBecause)
        assertEntry(web, "lastRun", ScheduledRunCardCopy.lastRun)
        assertEntry(web, "firstRun", ScheduledRunCardCopy.firstRun)
        assertEntry(web, "reported", ScheduledRunCardCopy.reported)
        assertEntry(web, "nothingReported", ScheduledRunCardCopy.nothingReported)
        assertEntry(web, "baseline", ScheduledRunCardCopy.baseline)
        assertEntry(web, "note", ScheduledRunCardCopy.note)
        assertEntry(web, "prompt", ScheduledRunCardCopy.prompt)
        assertEntry(web, "showDetails", ScheduledRunCardCopy.showDetails)
        assertEntry(web, "hideDetails", ScheduledRunCardCopy.hideDetails)
        assertEntry(web, "openSchedule", ScheduledRunCardCopy.openSchedule)
        assertEntry(web, "planned", ScheduledRunCardCopy.planned)
        assertEntry(web, "fired", ScheduledRunCardCopy.fired)
        assertEntry(web, "raw", ScheduledRunCardCopy.raw)
        XCTAssertTrue(web.contains("const SCHEDULED_RUN_FOLDED_KEYS = \(ScheduledRunCardCopy.foldedKeys);"),
                      "the fold drifted: \(Self.webLib) names a different number of keys while folded")
    }

    /// The built sentences — the run chip, the more-count, each state's reading — come from the same
    /// catalog keys at both ends, and read in English and in Chinese.
    func testTheBuiltSentencesAreTheWebsTemplates() throws {
        let web = try flat(Self.webLib)
        let zh = OrbitL10n(.zhHans)
        XCTAssertEqual(ScheduledRunCardCopy.run(12), "Run 12")
        XCTAssertEqual(ScheduledRunCardCopy.run(12, l10n: zh), "第 12 次运行")
        XCTAssertEqual(ScheduledRunCardCopy.more(6), "+6 more")
        XCTAssertEqual(ScheduledRunCardCopy.more(6, l10n: zh), "还有 6 条")
        XCTAssertEqual(ScheduledRunCardCopy.asked("Watch the release"), "Asked: “Watch the release”")
        XCTAssertEqual(ScheduledRunCardCopy.asked("Watch the release", l10n: zh), "要求：“Watch the release”")
        for (state, key) in [("NO_CHANGE", ScheduledRunCardCopy.states[.noChange]!),
                             ("CHANGED", ScheduledRunCardCopy.states[.changed]!),
                             ("FAILED", ScheduledRunCardCopy.states[.failed]!)] {
            XCTAssertTrue(web.contains("\(state): '\(key)'"), "the \(state) reading drifted")
        }
        XCTAssertEqual(ScheduledRunCardCopy.state(.noChange), "No change")
        XCTAssertEqual(ScheduledRunCardCopy.state(.changed), "Changed")
        XCTAssertEqual(ScheduledRunCardCopy.state(.failed), "Failed")
        XCTAssertEqual(ScheduledRunCardCopy.state(.noChange, l10n: zh), "无变化")
    }

    /// The few words the web card writes as JSX text rather than as a named constant.
    func testTheCardComponentWritesTheSameInlineWords() throws {
        let card = try flat(Self.webCard)
        XCTAssertTrue(card.contains("t('\(ScheduledRunCardCopy.undelivered)')"),
                      "the undelivered line drifted: \(Self.webCard) no longer writes it")
        XCTAssertTrue(card.contains("t(C.asked, { intent: card.intent })"),
                      "the asked line drifted: the web fills the intent into the same key")
        XCTAssertNotNil(card.range(of: #"` · \$\{relTime\(ts, t\)\}`"#, options: .regularExpression),
                        "the footnote's relative time drifted")
    }

    /// `scheduledRunDay` reads a calendar date in no zone at both ends: `Sep 27` for `2026-09-27`.
    func testTheDayReadsTheSameOnBothEnds() throws {
        let web = try flat(Self.webLib)
        XCTAssertTrue(web.contains("scheduleDateText(new Date(`${date}T00:00:00Z`), 'UTC', t)"),
                      "scheduledRunDay no longer reads a calendar date in no zone")
        XCTAssertEqual(ScheduledRunCardCopy.day("2026-09-27"), "Sep 27")
        XCTAssertEqual(ScheduledRunCardCopy.day("2026-12-05"), "Dec 5")
        XCTAssertEqual(ScheduledRunCardCopy.day("2026-09-27", l10n: OrbitL10n(.zhHans)), "9月27日")
    }
}
