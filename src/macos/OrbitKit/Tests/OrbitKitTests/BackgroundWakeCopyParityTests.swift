import Foundation
import XCTest
@testable import OrbitKit

/// The two clients say the same words about one wake, and this is the tripwire that keeps them
/// saying them.
///
/// `BackgroundWake.swift` is a hand-copy of the browser's reading of the blocks the control plane
/// opens a turn with (`lib/backgroundWake.ts`'s `parseBackgroundWake`) and of the card it draws
/// (`BackgroundWakeCard.tsx`). The Swift client and the browser bundle share no compiler, so a
/// sentence reworded at one end simply never appears at the other — and the one that matters most
/// here is the reading itself: a wording only one end recognises turns the whole turn back into an
/// empty bubble with a block of text under it, under a strip that calls it "context". That was the
/// bug being fixed, so it is the one this check exists to stop coming back.
///
/// Shaped after `WatchWakeCopyParityTests`, including the part that matters most: a missing
/// counterpart is a FAILURE and never an `XCTSkip`. A check that quietly opts out reports green on
/// exactly the day the thing it watches goes missing.
///
/// Deliberately NOT compared:
///  - `NO_OUTPUT`, which the browser declares and never uses. Mirroring dead code would only make
///    this end harder to read, and there is no behaviour on either side to hold together.
///  - The span in a wakeup's row. The browser formats it with `formatSpan` and this client with
///    `WatchProjection.duration`, which is that same function value for value — and the one that
///    holds the two together is `WatchWakeCopyParityTests`, where the span is read off the
///    browser's declaration. `BackgroundWakeTests` still pins both ends of the clamp the control
///    plane puts a delay in ([60, 86400] seconds), which is all of that range this row reaches.
final class BackgroundWakeCopyParityTests: XCTestCase {

    private static let webWake = "src/web/src/lib/backgroundWake.ts"
    private static let webCard = "src/web/src/components/BackgroundWakeCard.tsx"
    private static let nativeCard = "src/macos/OrbitApp/Sources/OrbitApp/Views/BackgroundWakeCardView.swift"
    private static let webTranscript = "src/web/src/components/Transcript.tsx"

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case missing(String)
        case notDeclared(what: String, file: String)

        var description: String {
            switch self {
            case .noRepo:
                return "\(BackgroundWakeCopyParityTests.webWake) was not found above this test file. "
                    + "OrbitKit's wake card is one half of a pair; if the web half moved, move this "
                    + "check with it rather than deleting it."
            case .missing(let path):
                return "\(path) was not found. Either it moved — then point this check at its new "
                    + "home — or it is gone, and this client is now mirroring something that no "
                    + "longer exists."
            case .notDeclared(let what, let file):
                return "\(what) was not found in \(file). Either it was renamed — then rename it "
                    + "here too, which is what this check is for — or it is gone."
            }
        }
    }

    /// The repo root, found by walking up from this file until the web's reader is under foot. Not a
    /// fixed number of `..` hops: how deep this test file sits is not the thing being asserted.
    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.webWake).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        // Deliberately a failure and not an `XCTSkip`, for the reason in the type's note above.
        throw ParityError.noRepo
    }

    /// A web source with its string literals put back together.
    ///
    /// TypeScript wraps a long sentence as `'…' + '…'` across lines and lets a value — a string or a
    /// regular expression — sit on the line under its `=`; where those wraps fall is a formatting
    /// decision while the words are the contract.
    private func flat(_ relative: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relative)
        guard FileManager.default.fileExists(atPath: url.path) else { throw ParityError.missing(relative) }
        return try String(contentsOf: url, encoding: .utf8)
            .replacingOccurrences(of: "['\"`]\\s*\\+\\s*['\"`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*(['\"`/])", with: "= $1", options: .regularExpression)
    }

    /// The one capture of `pattern`, or a failure naming what went missing rather than a green run
    /// comparing this end against nothing.
    private func capture(_ source: String, _ pattern: String, _ what: String,
                         _ file: String) throws -> String {
        let re = try NSRegularExpression(pattern: pattern, options: [.dotMatchesLineSeparators])
        guard let match = re.firstMatch(in: source, range: NSRange(source.startIndex..., in: source)),
              match.numberOfRanges > 1, let range = Range(match.range(at: 1), in: source) else {
            throw ParityError.notDeclared(what: what, file: file)
        }
        return String(source[range])
    }

    /// Every capture of `pattern`, in source order.
    private func captures(_ source: String, _ pattern: String) throws -> [String] {
        let re = try NSRegularExpression(pattern: pattern)
        return re.matches(in: source, range: NSRange(source.startIndex..., in: source)).compactMap {
            guard $0.numberOfRanges > 1, let range = Range($0.range(at: 1), in: source) else { return nil }
            return String(source[range])
        }
    }

    /// From one marker to the next occurrence of another, so a match elsewhere in the file cannot
    /// answer for the stretch being asserted about.
    private func section(_ source: String, from: String, to: String, _ file: String) throws -> String {
        guard let start = source.range(of: from),
              let end = source.range(of: to, range: start.upperBound..<source.endIndex) else {
            throw ParityError.notDeclared(what: "\(from) … \(to)", file: file)
        }
        return String(source[start.lowerBound..<end.lowerBound])
    }

    /// The other end writes exactly these words, in any of the three quotes it writes strings in.
    private func assertWritten(_ source: String, _ value: String, _ what: String, _ file: String,
                               line: UInt = #line) {
        let written = ["'", "\"", "`"].contains { source.contains("\($0)\(value)\($0)") }
        XCTAssertTrue(written, "\(what) drifted: \(file) no longer writes \(value.debugDescription)",
                      file: #filePath, line: line)
    }

    /// The other end renders exactly these words as an element's own text.
    ///
    /// Half the card's sentences are JSX text nodes rather than string literals — `<summary>What the
    /// agent received</summary>` — so there is neither a name nor a quote to anchor on. The anchor is
    /// the markup instead: the text has to sit between a tag's `>` and the next `<` or `{`, which a
    /// sentence quoted in a comment never does. A bare `contains` would let the file's own header
    /// prose satisfy the check, and a check a comment can satisfy is not a check.
    private func assertRendered(_ source: String, _ value: String, _ what: String, _ file: String,
                                line: UInt = #line) {
        let pattern = ">\\s*\(NSRegularExpression.escapedPattern(for: value))\\s*[<{]"
        let re = try? NSRegularExpression(pattern: pattern)
        let found = re?.firstMatch(in: source, range: NSRange(source.startIndex..., in: source)) != nil
        XCTAssertTrue(found,
                      "\(what) drifted: \(file) no longer renders \(value.debugDescription) as an "
                          + "element's own text",
                      file: #filePath, line: line)
    }

    /// A sentence the other end builds around a value of its own, so there is no whole literal to
    /// compare — the words either side of the interpolation are.
    private func assertBuilt(_ source: String, _ value: String, _ what: String, _ file: String,
                             line: UInt = #line) {
        XCTAssertTrue(source.contains(value),
                      "\(what) drifted: \(file) no longer builds \(value.debugDescription)",
                      file: #filePath, line: line)
    }

    // MARK: reading the turn the control plane opened

    /// The grammar of both blocks, character for character. This is the pair most expensive to get
    /// wrong: a wording only the browser matches is a wake this client draws as an empty message the
    /// account owner typed, with the block underneath — which is the screenshot this work started
    /// from. It is also the pair most likely to drift silently, since the 73 turns already in the
    /// record are read by these patterns alone.
    func testTheGrammarOfBothBlocksIsTheSameOnBothEnds() throws {
        let web = try flat(Self.webWake)
        let pairs = [
            ("BLOCK", BackgroundWakeText.blockPattern),
            ("JOB_HEAD", BackgroundWakeText.jobHeadPattern),
            ("TRIGGER", BackgroundWakeText.triggerPattern),
            ("STALL_TRIGGER", BackgroundWakeText.stallTriggerPattern),
            ("RUNNING_FOR", BackgroundWakeText.runningForPattern),
            ("QUIET_FOR", BackgroundWakeText.quietForPattern),
            ("WROTE_NOTHING", BackgroundWakeText.wroteNothingPattern),
            ("EXIT_CODE", BackgroundWakeText.exitCodePattern),
            ("KILL_REASON", BackgroundWakeText.killReasonPattern),
            ("REASON_GLOSS", BackgroundWakeText.reasonGlossPattern),
            ("OUTPUT_LINE", BackgroundWakeText.outputLinePattern),
            ("OUTPUT_TAIL", BackgroundWakeText.outputTailPattern),
            ("WAKEUP_TIMING", BackgroundWakeText.wakeupTimingPattern),
            ("WAKEUP_REASON", BackgroundWakeText.wakeupReasonPattern),
            ("WAKEUP_PROMPT", BackgroundWakeText.wakeupPromptPattern),
        ]
        for (name, mine) in pairs {
            let theirs = try capture(web, "const \(name) =\\s*/(.+?)/g?;", name, Self.webWake)
            XCTAssertEqual(mine, theirs,
                           "the \(name) pattern drifted — first is this client's, second is \(name) "
                               + "in \(Self.webWake). A wording only one end matches is a turn that "
                               + "end draws as a message somebody typed.")
        }
    }

    /// Every field of a wake goes by the same name on both ends, in the same order. The card is
    /// two readings of one block, and a field one end never learned to read is a row that is simply
    /// blank there.
    func testEveryFieldIsCalledWhatWebCallsIt() throws {
        let web = try flat(Self.webWake)
        let mine: [(String, Any)] = [
            ("BackgroundWakeJob", BackgroundWakeJob(id: "", kind: "", command: "", description: nil,
                                                    status: "", ended: false, exitCode: nil,
                                                    killReason: nil, outputPath: nil, outputFrom: nil,
                                                    outputTo: nil, outputTail: "")),
            ("ScheduledWakeup", ScheduledWakeup(askedAt: nil, delaySeconds: nil, dueAt: nil,
                                                reason: nil, prompt: "")),
            ("BackgroundWake", BackgroundWake(jobs: [], wakeups: [], text: "", rest: "")),
            ("BackgroundJobStall", BackgroundJobStall(runningForMs: nil, quietForMs: nil, lastOutputAt: nil,
                                                      wroteNothing: false)),
        ]
        for (name, value) in mine {
            let body = try section(web, from: "export interface \(name) {", to: "\n}", Self.webWake)
            let theirs = try captures(body, "(?m)^  (\\w+):")
            guard !theirs.isEmpty else {
                throw ParityError.notDeclared(what: "any field of \(name)", file: Self.webWake)
            }
            XCTAssertEqual(Mirror(reflecting: value).children.compactMap(\.label), theirs,
                           "\(name)'s fields drifted — first is this client's, second is the "
                               + "interface in \(Self.webWake).")
        }
    }

    // MARK: the card the reading becomes

    /// The line is a wakeup's alone: a job's end, new output or stall draws none (board C1), its card
    /// says it (`BgJobCard`), so the title is the wakeup's whatever else the turn carried.
    func testTheCardsTitlesMatchTheWebCard() throws {
        let web = try flat(Self.webCard)
        let titles = try section(web, from: "function backgroundWakeTitle(", to: "\n}", Self.webCard)

        assertWritten(titles, OrbitL10n.Sessions.consoleHandoffWaitWakeup,
                      "the title of a turn a wakeup opened", Self.webCard)
        XCTAssertEqual(BackgroundWakeCard.title(), OrbitL10n(.en).t(OrbitL10n.Sessions.consoleHandoffWaitWakeup))
        XCTAssertEqual(BackgroundWakeCard.title(), "Scheduled wakeup")
        XCTAssertNotEqual(BackgroundWakeCard.title(OrbitL10n(.zhHans)), BackgroundWakeCard.title())
        XCTAssertFalse(web.contains("Background job"), "\(Self.webCard) titles a job's news again")
    }

    /// A turn that is only a note is never an empty bubble on either end. The web draws it as the
    /// generic From Orbit line (`orbitOnlyTurn` → `OrbitEventLine`, owner rule 2026-11-16), which
    /// replaced the bare note; the clauses of `orbitOnlyTurn` are pinned in OrbitEventCopyParityTests.
    func testATurnThatIsOnlyANoteIsDrawnAloneWhereTheWebDrawsIt() throws {
        let transcript = try flat(Self.webTranscript)
        assertBuilt(transcript, "if (orbitOnlyTurn(node)) {", "when a turn is only a note", Self.webTranscript)
        assertBuilt(transcript, "<OrbitEventLine", "the note drawn as the From Orbit line", Self.webTranscript)
    }

    func testTheLineNamesAndClosesInTheSameWords() throws {
        let web = try flat(Self.webCard)
        let name = try section(web, from: "function backgroundWakeName(", to: "\n}", Self.webCard)

        XCTAssertEqual(BackgroundWakeCard.lineName(wake(jobs: [], wakeups: [wakeup(reason: "watching CI")])),
                       "watching CI")
        assertBuilt(name, "return wake.wakeups[0]?.reason ?? null;", "what a wakeup's line calls it", Self.webCard)
        XCTAssertNil(BackgroundWakeCard.lineName(wake(jobs: [job(description: "upgrade")])))
        // The clock, always: nothing has come out of a wakeup, it only came due.
        assertBuilt(web, "<span className=\"bgwake-mark is-pending\">", "the line's mark", Self.webCard)
    }

    /// The bar pinned to the top of the transcript does not point at this turn: it is a line inside
    /// the answer, so the bar keeps naming the question (`StickySummary.isAnchor`, which
    /// `StickySummaryTests` holds). The browser's half of that rule is the round mark its scanner
    /// reads, which the line must never carry.
    func testTheLineIsNoTurnTheStickyBarPointsAt() throws {
        let web = try flat(Self.webCard)
        let root = try section(web, from: "className={`bgwake ", to: "data-seq={seq}>", Self.webCard)

        XCTAssertFalse(root.contains("data-orbit-round"), "the line's root carries what the bar's scanner reads")
        // The attribute, not a comment naming it in backticks.
        XCTAssertNil(web.range(of: "data-orbit-round(?!`)", options: .regularExpression),
                       "\(Self.webCard) carries the round mark the bar's scanner reads, so the bar hides "
                           + "over the line and the question leaves it")
    }

    func testTheCardsOwnLinesMatchTheWebCard() throws {
        let web = try flat(Self.webCard)

        // Who queued it, in the fold: nobody typed this.
        assertDraws(web, BackgroundWakeCard.meta, "the line saying a wakeup queued the turn", Self.webCard)
        // When, on the line itself.
        assertBuilt(web, "className=\"bgwake-time\">{relTime(ts, t)}", "how the line dates itself", Self.webCard)

        assertDraws(web, BackgroundWakeCard.undelivered, "the undelivered line", Self.webCard)
        assertDraws(web, BackgroundWakeCard.rawSummary,
                    "the fold the original text stays behind", Self.webCard)

        // Scheduled prompts keep their logical-line threshold.
        let shown = try capture(web, "const TAIL_LINES = (\\d+)", "TAIL_LINES", Self.webCard)
        XCTAssertEqual(String(BackgroundWakeCard.tailLines), shown)
    }

    func testTheDetailsLabelIsTheSameOnBothClients() throws {
        let web = try flat(Self.webCard)
        let native = try flat(Self.nativeCard)
        assertDraws(web, OrbitL10n.Sessions.transcriptDetails, "the details label", Self.webCard)
        assertBuilt(native, "Text(l10n.t(OrbitL10n.Sessions.transcriptDetails))", "the details label", Self.nativeCard)
        XCTAssertEqual(OrbitL10n(.en).t(OrbitL10n.Sessions.transcriptDetails), "Details")
        XCTAssertFalse(native.contains("Job details"), "the line still opens a job's details: its card has them")
    }

    /// A job that ends while a turn runs is written into that turn (a steer), and both ends say under
    /// its line how far it got, in a steer's words (`SteerDelivery`, held to the web's own table by
    /// `steerDeliveryParity.test.ts`) — for a steer alone, and never for one known not to have arrived,
    /// which the undelivered line already says.
    func testASteeredWakeSaysHowFarItGotWhereTheWebLineDoes() throws {
        let card = try flat(Self.webCard)
        assertBuilt(card, "{steer && <div className=\"bgwake-steer\">{steer}</div>}",
                    "the line a steered wake's progress is said on", Self.webCard)
        let transcript = try flat(Self.webTranscript)
        assertBuilt(transcript, "const undelivered = node.delivery === 'failed' || node.delivery === 'unconfirmed';",
                    "which wake lines count as never having arrived", Self.webTranscript)
        assertBuilt(transcript, "steer={node.steer && !undelivered ? steerDeliveryState(node.delivery, t).label : undefined}",
                    "which wake lines say how far they got", Self.webTranscript)

        XCTAssertEqual(BackgroundWakeCard.steerState(steer: true, delivery: "written", undelivered: false),
                       SteerDelivery.state("written").label)
        XCTAssertNil(BackgroundWakeCard.steerState(steer: true, delivery: "unconfirmed", undelivered: false))
        XCTAssertNil(BackgroundWakeCard.steerState(steer: true, delivery: "failed", undelivered: true))
        XCTAssertNil(BackgroundWakeCard.steerState(steer: false, delivery: "written", undelivered: false))
    }

    func testTheRowsUnderTheCardMatchTheWebCard() throws {
        let web = try flat(Self.webCard)

        // A wakeup's row: how far out it was asked for, and when it came due.
        let wakeupMeta = try section(web, from: "className=\"bgwake-wakeup-meta\"", to: "</div>",
                                     Self.webCard)
        assertBuilt(wakeupMeta, "t('\(OrbitL10n.Projects.wakeAskedFor)', { span: spanWords(formatSpan(wakeup.delaySeconds * 1000), t) })",
                    "how far out a wakeup was asked for", Self.webCard)
        assertBuilt(wakeupMeta, "t('\(OrbitL10n.Projects.wakeCameDue)', { ago: relTime(wakeup.dueAt, t) })",
                    "when a wakeup came due", Self.webCard)
        assertWritten(wakeupMeta, " · ", "what parts the wakeup's row apart", Self.webCard)
    }

    /// The other end draws the catalog message this client holds the key of, and both languages have it.
    private func assertDraws(_ source: String, _ key: String, _ what: String, _ file: String,
                             line: UInt = #line) {
        XCTAssertTrue(source.contains("t('\(key)')"), "\(what) drifted: \(file) no longer draws \(key)",
                      file: #filePath, line: line)
        let en = OrbitL10n(.en).t(key), zh = OrbitL10n(.zhHans).t(key)
        XCTAssertNotEqual(en, key, "\(key) is not in the catalog", file: #filePath, line: line)
        XCTAssertNotEqual(zh, en, "\(key) has no Chinese", file: #filePath, line: line)
    }

    // MARK: fixtures

    private func wake(jobs: [BackgroundWakeJob], wakeups: [ScheduledWakeup] = []) -> BackgroundWake {
        BackgroundWake(jobs: jobs, wakeups: wakeups, text: "", rest: "")
    }

    private func wakeup(reason: String?) -> ScheduledWakeup {
        ScheduledWakeup(askedAt: nil, delaySeconds: nil, dueAt: nil, reason: reason, prompt: "")
    }

    private func job(status: String = "completed", ended: Bool = true, exitCode: Int? = 0,
                     killReason: String? = nil, description: String? = nil,
                     stall: BackgroundJobStall? = nil) -> BackgroundWakeJob {
        BackgroundWakeJob(id: "bgj_1", kind: "job", command: "bash a.sh", description: description,
                          status: status, ended: ended, exitCode: exitCode, killReason: killReason,
                          outputPath: nil, outputFrom: nil, outputTo: nil, outputTail: "", stall: stall)
    }

    private func stall() -> BackgroundJobStall {
        BackgroundJobStall(runningForMs: 15 * 60_000, quietForMs: 15 * 60_000, lastOutputAt: nil, wroteNothing: false)
    }
}
