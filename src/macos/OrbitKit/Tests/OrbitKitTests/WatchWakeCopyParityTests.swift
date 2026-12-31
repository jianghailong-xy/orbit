import Foundation
import XCTest
@testable import OrbitKit

/// The two clients say the same words about one watch, and this is the tripwire that keeps them
/// saying them.
///
/// `WatchWake.swift` is a hand-copy of the browser's reading of a wake (`lib/watches.ts`'s
/// `parseWatchWake`) and of the card it draws (`WatchWakeCard.tsx`), and the console's Watching strip
/// is a hand-copy of `WatchRelations.tsx`. The Swift client and the browser bundle
/// share no compiler, so a sentence reworded at one end simply never appears at the other — and the
/// one that matters most here is the reading itself: a head line the server reworded, or a marker
/// only one end knows, turns every wake back into a bubble that looks typed by the user. That was the
/// bug being fixed, so it is the one this check exists to stop coming back.
///
/// Shaped after `CriteriaDecisionCopyParityTests`, including the part that matters most: a missing
/// counterpart is a FAILURE and never an `XCTSkip`. A check that quietly opts out reports green on
/// exactly the day the thing it watches goes missing.
///
/// Deliberately NOT compared, and each for a reason the code gives:
///  - `WatchProjection.metWord`, the verb a LIVE card counts progress in. The browser always says
///    "met" there; this client says what the condition's own leaf says, and two of its session verbs
///    read differently on purpose. `WatchWakeCard.reasonWord` — the words a recorded Match is read
///    back in — IS compared, because that is the same sentence about the same string.
///  - `WatchProjection.condition`, which this client has said its own way since before the card
///    existed and which the Edit sheet's picker and the detail sheet both read.
///  - The changed-target line's middle: the browser prints an id because it has no name to print,
///    while this client names the target it holds. The sentence around it is compared.
final class WatchWakeCopyParityTests: XCTestCase {

    private static let webWatches = "src/web/src/lib/watches.ts"
    private static let webWakeCard = "src/web/src/components/WatchWakeCard.tsx"
    private static let webRelations = "src/web/src/components/WatchRelations.tsx"
    private static let webWorkspace = "src/web/src/components/WorkspaceView.tsx"

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case missing(String)
        case notDeclared(what: String, file: String)

        var description: String {
            switch self {
            case .noRepo:
                return "\(WatchWakeCopyParityTests.webWatches) was not found above this test file. "
                    + "OrbitKit's watch card is one half of a pair; if the web half moved, move this "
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

    /// The repo root, found by walking up from this file until the web's watch reader is under foot.
    /// Not a fixed number of `..` hops: how deep this test file sits is not the thing being asserted.
    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.webWatches).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        // Deliberately a failure and not an `XCTSkip`, for the reason in the type's note above.
        throw ParityError.noRepo
    }

    /// A web source with its string literals put back together.
    ///
    /// TypeScript wraps a long sentence as `'…' + '…'` across lines and lets a value sit on the line
    /// under its `=`; where those wraps fall is a formatting decision while the words are the
    /// contract. Both quote styles are joined, because a sentence with an apostrophe in it — "the
    /// watch won't send it again" — is written in double quotes at the other end.
    private func flat(_ relative: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relative)
        guard FileManager.default.fileExists(atPath: url.path) else { throw ParityError.missing(relative) }
        return try String(contentsOf: url, encoding: .utf8)
            .replacingOccurrences(of: "['\"`]\\s*\\+\\s*['\"`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*(['\"])", with: "= $1", options: .regularExpression)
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

    /// A number the browser declares, as a number — the widths `formatSpan`'s buckets are built
    /// out of, so the expectations below can be derived from them rather than typed out again.
    private func number(_ source: String, _ pattern: String, _ what: String) throws -> Int {
        try XCTUnwrap(Int(try capture(source, pattern, what, Self.webWatches)))
    }

    /// Every capture of `pattern`, in source order.
    private func captures(_ source: String, _ pattern: String) throws -> [String] {
        let re = try NSRegularExpression(pattern: pattern)
        return re.matches(in: source, range: NSRange(source.startIndex..., in: source)).compactMap {
            guard $0.numberOfRanges > 1, let range = Range($0.range(at: 1), in: source) else { return nil }
            return String(source[range])
        }
    }

    /// The other end writes exactly these words, in any of the three quotes it writes strings in.
    /// Anchored on more than the sentence where there is a name to anchor on (`prefix`), because a
    /// check a comment can satisfy is not a check.
    private func assertWritten(_ source: String, prefix: String = "", _ value: String, _ what: String,
                               _ file: String, line: UInt = #line) {
        let written = ["'", "\"", "`"].contains { source.contains("\(prefix)\($0)\(value)\($0)") }
        XCTAssertTrue(written,
                      "\(what) drifted: \(file) no longer writes \(prefix.isEmpty ? "" : prefix)"
                          + "\(value.debugDescription)",
                      file: #filePath, line: line)
    }

    /// The other end renders this catalog key as an element's own text: `<summary>{t('projects.watchWakeReceived')}`.
    ///
    /// The card's lines are JSX expressions, not named constants, so there is no name to anchor on. The
    /// anchor is the markup instead: `{t('key')}` has to sit between a tag's `>` and the next `<` or `{`,
    /// which a key quoted in a comment never does. A bare `contains` would let the file's own header
    /// prose satisfy the check, and a check a comment can satisfy is not a check.
    private func assertRenderedKey(_ source: String, _ key: String, _ what: String, _ file: String,
                                   line: UInt = #line) {
        let pattern = ">\\s*\\{t\\('\(NSRegularExpression.escapedPattern(for: key))'\\)\\}\\s*[<{]"
        let re = try? NSRegularExpression(pattern: pattern)
        let found = re?.firstMatch(in: source, range: NSRange(source.startIndex..., in: source)) != nil
        XCTAssertTrue(found,
                      "\(what) drifted: \(file) no longer renders t('\(key)') as an element's own text",
                      file: #filePath, line: line)
    }

    // MARK: reading the turn a watch queued

    /// The grammar of the head line, character for character. This is the pair most expensive to get
    /// wrong: a pattern only the browser knows is a wake this client draws as the user's own message,
    /// UUID, payload and all — which is the screenshot this work started from.
    func testTheWakesGrammarIsTheSameOnBothEnds() throws {
        let web = try flat(Self.webWatches)
        let pattern = try capture(web, "const WAKE_HEAD =\\s*/(.+?)/;", "WAKE_HEAD", Self.webWatches)
        XCTAssertEqual(WatchWakeText.headPattern, pattern,
                       "the wake's head line drifted — first is WatchWakeText.headPattern (this "
                           + "client), second is WAKE_HEAD in \(Self.webWatches). A head only one end "
                           + "matches is a wake that end draws as a message somebody typed.")
        let mark = try capture(web, "const WAKE_MARK =\\s*'(.+?)';", "WAKE_MARK", Self.webWatches)
        XCTAssertEqual(WatchWakeText.mark, mark,
                       "the sentence saying a watch queued the turn drifted — it is the one part of "
                           + "a wake a person cannot accidentally reproduce, so both ends require it.")
    }

    /// The words a recorded Match is read back in — "2 of 2 done". The browser prints these for the
    /// same `reason` string, so a leaf reworded at one end is one wake reading two ways.
    func testAMatchsReasonIsReadInTheSameWords() throws {
        let web = try flat(Self.webWatches)
        for leaf in WatchLeaf.allCases where leaf != .unknown {
            let entry = try capture(web, "\(leaf.rawValue): \\{(.*?)\\}",
                                    "LEAF_COPY.\(leaf.rawValue)", Self.webWatches)
            let met = try capture(entry, "met: '(.*?)'", "LEAF_COPY.\(leaf.rawValue).met", Self.webWatches)
            // LEAF_COPY holds catalog keys: this end reads the same key, in the reader's language.
            XCTAssertEqual(WatchProjection.leafCopy(leaf)?.met, met,
                           "the word \(leaf.rawValue) is counted in drifted — first is "
                               + "WatchWakeCard.reasonWord's key, second is LEAF_COPY.\(leaf.rawValue).met.")
            XCTAssertEqual(WatchWakeCard.reasonWord(leaf), OrbitL10n(.en).t(met), leaf.rawValue)
            XCTAssertEqual(WatchWakeCard.reasonWord(leaf, l10n: OrbitL10n(.zhHans)), OrbitL10n(.zhHans).t(met), leaf.rawValue)
        }
        // And the sentence the word sits in.
        XCTAssertTrue(web.contains("t('projects.watchReasonPart', { held: held!, total: total!, met: t(copy.met) })"),
                      "describeReason no longer counts a leaf in projects.watchReasonPart")
        XCTAssertEqual(WatchWakeCard.describeReason("ALL TASK_DONE 2/2"), "2 of 2 done")
        XCTAssertEqual(WatchWakeCard.describeReason("ALL TASK_DONE 2/2", l10n: OrbitL10n(.zhHans)), "2 个中有 2 个已完成")
    }

    // MARK: the card the reading becomes

    func testTheCardsTitlesAndEndsMatchTheWebCard() throws {
        let web = try flat(Self.webWakeCard)
        // The web's TITLE and WHY hold catalog keys: the same keys here, drawn in the reader's language.
        for kind in WatchWakeKind.allCases {
            let key = try XCTUnwrap(WatchWakeCard.titleKeys[kind], kind.rawValue)
            assertWritten(web, prefix: "\(kind.rawValue): ", key, "the title of a \(kind.rawValue) wake", Self.webWakeCard)
            XCTAssertEqual(WatchWakeCard.title(kind), OrbitL10n(.en).t(key))
        }
        XCTAssertEqual(WatchWakeCard.title(.matched), "Watch triggered")
        XCTAssertEqual(WatchWakeCard.title(.matched, l10n: OrbitL10n(.zhHans)), "监控已触发")
        // The three ends' sentences: each is the only thing that says this session will not be woken
        // by that watch again.
        for kind in WatchWakeKind.allCases where kind != .matched {
            let key = try XCTUnwrap(WatchWakeCard.whyKeys[kind], kind.rawValue)
            let wake = WatchWake(watchId: "w", kind: kind, generation: nil, reason: nil, changedTargets: [])
            assertWritten(web, prefix: "\(kind.rawValue): ", key, "what a \(kind.rawValue) wake says happened",
                          Self.webWakeCard)
            XCTAssertEqual(WatchWakeCard.why(wake), OrbitL10n(.en).t(key))
        }
        let expired = WatchWake(watchId: "w", kind: .expired, generation: nil, reason: nil, changedTargets: [])
        XCTAssertEqual(WatchWakeCard.why(expired),
                       "Its deadline passed before its condition held. It will not wake this session again.")
        XCTAssertEqual(WatchWakeCard.why(expired, l10n: OrbitL10n(.zhHans)), "在条件满足前已到截止时间。它不会再次唤醒此会话。")
        let held = WatchWake(watchId: "w", kind: .matched, generation: 1, reason: nil, changedTargets: [])
        XCTAssertTrue(web.contains("wake.reason ? describeReason(wake.reason, t) : t('projects.watchWakeWhyHeld')"),
                      "what a Match with no reason says drifted: \(Self.webWakeCard) no longer draws projects.watchWakeWhyHeld")
        XCTAssertEqual(WatchWakeCard.why(held), "Its condition held.")
        XCTAssertEqual(WatchWakeCard.why(held, l10n: OrbitL10n(.zhHans)), "其条件已满足。")
    }

    func testTheCardsOwnLinesMatchTheWebCard() throws {
        let web = try flat(Self.webWakeCard)
        // The provenance line, which is why the card exists: nobody typed this.
        assertRenderedKey(web, OrbitL10n.Projects.watchWakeQueuedBy, "the line saying nobody typed the turn",
                          Self.webWakeCard)
        let plain = WatchWake(watchId: "w", kind: .matched, generation: nil, reason: nil, changedTargets: [])
        XCTAssertEqual(WatchWakeCard.meta(plain), "Queued by a watch, not typed by you")
        XCTAssertEqual(WatchWakeCard.meta(plain, l10n: OrbitL10n(.zhHans)), "由监控排入，并非你输入")
        assertRenderedKey(web, WatchWakeCard.undelivered, "the undelivered line", Self.webWakeCard)
        assertRenderedKey(web, WatchWakeCard.rawSummary, "the fold the original text stays behind",
                          Self.webWakeCard)
        // How many targets are named before the card stops counting them out.
        let shown = try capture(web, "const SHOWN_CHANGES = (\\d+)", "SHOWN_CHANGES", Self.webWakeCard)
        XCTAssertEqual(String(WatchWakeCard.shownChanges), shown)
        // The generation seal, and the sentence a changed target ends in.
        XCTAssertTrue(web.contains("t('projects.watchWakeGeneration', { number: String(wake.generation) })"),
                      "the generation seal drifted")
        XCTAssertTrue(web.contains("t('projects.watchWakeIsNow', { status: statusWord(target.status, t) })"),
                      "what a changed target is now drifted")
        let sealed = WatchWake(watchId: "w", kind: .matched, generation: 3, reason: nil, changedTargets: [])
        XCTAssertEqual(WatchWakeCard.meta(sealed, l10n: OrbitL10n(.zhHans)), "由监控排入，并非你输入 · 第 3 代")
    }

    // MARK: the line the card became

    /// What the line says after its title and closes on, in the same words on both ends: the one
    /// target that moved, or how many did; its status, or how many of several failed.
    func testTheLineNamesAndClosesInTheSameWords() throws {
        let web = try flat(Self.webWakeCard)
        let name = try capture(web, "function lineName\\((.*?)\\n\\}", "lineName", Self.webWakeCard)
        let closing = try capture(web, "function lineStatus\\((.*?)\\n\\}", "lineStatus", Self.webWakeCard)

        // Several: counted in the noun the Watching strip counts in.
        XCTAssertTrue(name.contains("kinds.size !== 1 ? 'projects.watchNounTarget' : kinds.has('LANDING_HOLD') ? "
                                        + "'projects.watchNounLandingHold' : kinds.has('TASK') ? "
                                        + "'projects.watchNounTask' : 'projects.watchNounSession'"),
                      "the noun several targets are counted in drifted from \(Self.webWakeCard)")
        XCTAssertTrue(name.contains("t('projects.watchTargetCount', { count: String(changed.length), noun })"),
                      "how several targets are counted drifted")
        let three = wake([target("T1"), target("T2"), target("T3")])
        XCTAssertEqual(WatchWakeCard.lineName(three), "3 tasks")
        XCTAssertEqual(WatchWakeCard.lineName(wake([target("T1"), target("S1", kind: .session)])), "2 targets")
        XCTAssertEqual(WatchWakeCard.lineName(three, l10n: OrbitL10n(.zhHans)), "3 个任务")
        XCTAssertEqual(WatchWakeCard.lineName(wake([target("H1", kind: .landingHold), target("H2", kind: .landingHold)])), "2 branches")
        XCTAssertEqual(WatchWakeCard.lineName(wake([target("H1", kind: .landingHold)])), "branch H1")
        // One: by its title, else its kind and the END of its id — the start of a UUIDv7 is the minute
        // it was made in, which every target made that minute shares.
        XCTAssertTrue(name.contains("linkId(changed[0].id).slice(-8)"),
                      "the browser no longer names a lone untitled target by the end of its id")
        XCTAssertEqual(WatchWakeCard.lineName(wake([target("01a11e30-5f2c-7d41-9b2e-8c3f4a5b6c7d")])),
                       "Task 4a5b6c7d")
        XCTAssertEqual(WatchWakeCard.lineName(wake([target("T1")]), name: "Land the redirect fix"),
                       "Land the redirect fix")
        XCTAssertNil(WatchWakeCard.lineName(wake([])), "a wake naming no target names none on the line")

        XCTAssertTrue(closing.contains("if (changed.length === 1) return changed[0].status ? statusWord(changed[0].status, t) : null;"),
                      "a lone target's line no longer closes on its status in \(Self.webWakeCard)")
        XCTAssertEqual(WatchWakeCard.lineStatus(wake([target("T1", status: "DONE")])), "DONE")
        XCTAssertEqual(WatchWakeCard.lineStatus(wake([target("T1", status: "DONE")]), l10n: OrbitL10n(.zhHans)), "已完成")
        XCTAssertTrue(closing.contains("t('projects.watchReasonPart', {")
                          && closing.contains("held: String(failed.length), total: String(changed.length), "
                                                  + "met: t(LEAF_COPY.TASK_FAILED.met),"),
                      "how many of several failed drifted")
        XCTAssertEqual(WatchWakeCard.lineStatus(wake([target("T1", status: "FAILED"), target("T2", status: "DONE")])),
                       "1 of 2 failed")
        XCTAssertNil(WatchWakeCard.lineStatus(wake([target("T1", status: "DONE"), target("T2", status: "DONE")])))

        // What a failure is, which is what takes the line's error tone.
        XCTAssertTrue(web.contains("const isFailed = (target: ChangedTarget) => target.status === 'FAILED';"),
                      "what counts as a failed target drifted")
        XCTAssertTrue(WatchWakeCard.isFailed(target("T1", status: "FAILED")))
        XCTAssertFalse(WatchWakeCard.isFailed(target("T1", status: "CANCELLED")))
        // And what the chevron is labelled: the background line's word for a fold that holds no job.
        assertRenderedKey(web, WatchWakeCard.details, "the line's details label", Self.webWakeCard)
    }

    /// The bar pinned to the top of the transcript does not point at this turn: it is a line inside
    /// the answer, so the bar keeps naming the question (`StickySummary.isAnchor`, which
    /// `StickySummaryTests` holds). The browser's half of that rule is the round mark its scanner
    /// reads, which the line must never carry. Named in the card's own words it took the bar over the
    /// reply the agent simply carried on with, and the question left the screen.
    func testTheLineIsNoTurnTheStickyBarPointsAt() throws {
        let card = try flat(Self.webWakeCard)
        // The attribute, not a comment naming it in backticks.
        XCTAssertNil(card.range(of: "data-orbit-round(?!`)", options: .regularExpression),
                       "\(Self.webWakeCard) carries the round mark the bar's scanner reads, so the bar hides "
                           + "over the line and the question leaves it")

        // The scanner itself still reaches the rounds Orbit opened (an exception item's, a task run's
        // opening), and passes over them, as `StickySummary.isOrbits` does here. The browser names the
        // question in the pill at the top of the transcript, not in a bar (owner, 2026-11-25), so it has
        // no label of its own to hold to this client's.
        let web = try flat(Self.webWorkspace)
        XCTAssertTrue(web.contains("[data-orbit-round]:not(.is-queued)"),
                      "the browser's scanner no longer reaches a round Orbit opened — it is back "
                          + "to `.chat-user` bubbles alone.")
        XCTAssertTrue(web.contains("if (!bubbles[i].hasAttribute('data-orbit-round')) mine = bubbles[i]"),
                      "the browser's question no longer passes over a round Orbit opened.")
    }

    // MARK: the span both the card's EXPIRES row and the strip count off

    /// How long is left, in units. This pair had already drifted: the browser said "3h 20m" and this
    /// client "3h" — one deadline read two ways, on the card's EXPIRES row, in `deadline(for:)` and
    /// on the strip above the composer, which are every place either client prints a span.
    ///
    /// Held to the browser's declaration rather than to a table of strings written out here: the
    /// bucket widths are read out of `formatSpan` and the expectations built from them, so a bucket
    /// widened at that end and not this one fails right here.
    func testASpanIsCountedOffInTheBrowsersUnits() throws {
        let web = try flat(Self.webWatches)
        let body = try capture(web, "export function formatSpan\\(.*?\\{(.*?)\\n\\}", "formatSpan",
                               Self.webWatches)

        // The units, then the order the buckets are tried in.
        for (unit, value) in [("SECOND", "1_000"), ("MINUTE", "60 * SECOND"),
                              ("HOUR", "60 * MINUTE"), ("DAY", "24 * HOUR")] {
            XCTAssertEqual(try capture(web, "const \(unit) = (.+?);", unit, Self.webWatches), value,
                           "the browser's \(unit) is no longer \(value.debugDescription), and this "
                               + "client still counts in it — every span it prints is now off by "
                               + "the difference.")
        }
        XCTAssertEqual(try captures(body, "abs < ([A-Z]+)"), ["MINUTE", "HOUR", "DAY"],
                       "formatSpan's buckets drifted: this client tries seconds, then minutes, then "
                           + "hours, then days, and nothing else.")
        // Each piece, built the browser's way — off the remainder, floored rather than rounded, and
        // never from a negative span.
        for piece in ["Math.max(0, ms)", "Math.floor(abs / SECOND)", "Math.floor(abs / MINUTE)",
                      "Math.floor(abs / HOUR)", "Math.floor((abs % HOUR) / MINUTE)",
                      "Math.floor(abs / DAY)", "Math.floor((abs % DAY) / HOUR)"] {
            XCTAssertTrue(body.contains(piece),
                          "formatSpan no longer computes \(piece.debugDescription), which this "
                              + "client does — the two now round one span to different numbers.")
        }

        // How wide the two compound buckets are, and the least a sub-minute span is ever called.
        let least = try number(body, "Math\\.max\\((\\d+), Math\\.floor\\(abs / SECOND\\)\\)\\}s",
                               "the floor under a span of under a minute")
        let hoursSayingMinutes = try number(
            body, "h < (\\d+) && m > 0 \\? `\\$\\{h\\}h \\$\\{m\\}m` : `\\$\\{h\\}h`",
            "how few hours still get their minutes said")
        let daysSayingHours = try number(
            body, "d < (\\d+) && h > 0 \\? `\\$\\{d\\}d \\$\\{h\\}h` : `\\$\\{d\\}d`",
            "how few days still get their hours said")

        let hour = 3_600, day = 86_400
        XCTAssertEqual(WatchProjection.duration(0), "\(least)s", "a deadline just reached is not 0s")
        XCTAssertEqual(WatchProjection.duration(40), "40s")
        XCTAssertEqual(WatchProjection.duration(12 * 60), "12m")
        XCTAssertEqual(WatchProjection.duration(TimeInterval(hour - 1)), "59m")
        // Inside each compound bucket the smaller unit is said; at its edge it is dropped.
        XCTAssertEqual(WatchProjection.duration(TimeInterval((hoursSayingMinutes - 1) * hour + 20 * 60)),
                       "\(hoursSayingMinutes - 1)h 20m")
        XCTAssertEqual(WatchProjection.duration(TimeInterval(hoursSayingMinutes * hour + 20 * 60)),
                       "\(hoursSayingMinutes)h")
        XCTAssertEqual(WatchProjection.duration(TimeInterval((daysSayingHours - 1) * day + 4 * hour)),
                       "\(daysSayingHours - 1)d 4h")
        XCTAssertEqual(WatchProjection.duration(TimeInterval(daysSayingHours * day + 4 * hour)),
                       "\(daysSayingHours)d")
    }

    // MARK: the strip above the composer

    /// The line the strip always opens as: the fixed "Watching" title, then what the wait is for —
    /// the one target a lone watch over one names, the threshold a lone watch over several asks
    /// for, or the distinct targets several watches cover — and, when it names no one target,
    /// Tasks created here's sentence over where they stand.
    func testTheStripsOneLineMatchesTheBrowsers() throws {
        let web = try flat(Self.webRelations)
        // The title is a constant, not a state word: "Watching" alone, with the target beside it.
        XCTAssertTrue(web.contains("className=\"bg-tray-title ct-head\">{t(STRIP_LABEL)}"),
                      "the strip's title drifted: \(Self.webRelations) no longer renders it from "
                          + "STRIP_LABEL — first is WatchProjection.stripLabel.")
        // Several targets: the sentence Tasks created here writes, over where each target stands.
        XCTAssertTrue(web.contains("<CountLine counts={stripCounts(live)} />"),
                      "the line over several targets stopped writing Tasks created here's sentence "
                          + "from `stripCounts`, which this client writes through "
                          + "WatchSessionSummary.lineParts.")
        // The middle: a lone watch's own threshold, or the targets several watches cover — worked out
        // once in the shared library's `stripLine`, which the session list's rows read too.
        XCTAssertTrue(web.contains("stripLine(waitingOn, t)"),
                      "the strip stopped taking its line from \(Self.webWatches)'s `stripLine`, the one "
                          + "the session list's rows say as well.")
        let lib = try flat(Self.webWatches)
        XCTAssertTrue(lib.contains("thresholdOf(waitingOn[0].predicate, named)"),
                      "the strip's middle stopped reading the lone watch's own threshold — the "
                          + "condition's count, not the target set's, is what the line states.")
        XCTAssertTrue(lib.contains("noun: targetNoun(waited, live.length, t)"),
                      "how several watches are counted drifted: \(Self.webWatches) no longer "
                          + "counts the distinct targets in the same noun the cards use, a task's run "
                          + "session as that task.")
        // Which shape the line takes: one watch over one live target names it, anything else counts.
        let lone = try XCTUnwrap(WatchSessionSummary(sessionID: "S1", watches: [
            WatchFixture.watch(id: "W1", targets: [WatchFixture.target("T1")]),
        ]))
        XCTAssertNotNil(lone.lineTarget, "a lone watch over one live target names it")
        // One watch over four, and its condition asks for one of them: "4 targets" is what the
        // watch covers, "any 1 of 4 tasks" is what it is waiting for.
        let waitOne = try XCTUnwrap(WatchSessionSummary(sessionID: "S1", watches: [
            WatchFixture.watch(id: "W1", predicate: WatchFixture.any("TASK_TERMINAL"),
                               targets: WatchFixture.tasks(4)),
        ]))
        XCTAssertNil(waitOne.lineTarget, "four targets are counted, not named")
        XCTAssertEqual(waitOne.lineTargetWord, "any 1 of 4 tasks")
        // The same watch asking for all four.
        let waitAll = try XCTUnwrap(WatchSessionSummary(sessionID: "S1", watches: [
            WatchFixture.watch(id: "W1", targets: WatchFixture.tasks(4, met: 2)),
        ]))
        XCTAssertEqual(waitAll.lineTargetWord, "all 4 tasks")
        // A quorum states its own count at both ends, never past the targets it reads: the
        // browser's branch is asserted here beside this client's word, so neither drifts.
        let webLib = try flat(Self.webWatches)
        XCTAssertTrue(webLib.contains("if (p.kind === 'AT_LEAST') return { needed: Math.min(p.count, of), of };"),
                      "the browser stopped stating an AT_LEAST's own count: \(Self.webWatches) no "
                          + "longer reads the quorum through `thresholdOf`, as this client's line does.")
        let quorum = try XCTUnwrap(WatchSessionSummary(sessionID: "S1", watches: [
            WatchFixture.watch(id: "W1", predicate: ["kind": "AT_LEAST", "count": 2,
                                                     "over": "ALL_TARGETS", "leaf": "TASK_TERMINAL"],
                               targets: WatchFixture.tasks(4), predicateVersion: 2),
        ]))
        XCTAssertEqual(quorum.lineTargetWord, "2 of 4 tasks")
        let several = try XCTUnwrap(WatchSessionSummary(sessionID: "S1", watches: [
            WatchFixture.watch(id: "W1", targets: [WatchFixture.target("T1"), WatchFixture.target("T2")]),
            WatchFixture.watch(id: "W2", targets: [WatchFixture.target("T2")]),
        ]))
        XCTAssertNil(several.lineTarget)
        XCTAssertEqual(several.lineTargetCount, 2, "T1 and T2, not T1, T2 and T2 again")
        XCTAssertEqual(several.lineTargetWord, "2 tasks")
    }

    // MARK: the wake that is still queued

    /// Withdrawing a wake is not Cancel, and both ends have to say so in the same words: this is the
    /// one action on either client that destroys something no one can send again.
    func testWithdrawingAQueuedWakeSaysTheSameThingOnBothEnds() throws {
        let web = try flat(Self.webWorkspace)
        for (key, value, what) in [
            (OrbitL10n.Sessions.consoleWithdrawWakeDetail, WatchWakeQueue.consequence, "what withdrawing a wake costs"),
            (OrbitL10n.Sessions.trayQueued, WatchWakeQueue.status, "the queued wake's status line"),
            (OrbitL10n.Sessions.consoleWithdrawWake, WatchWakeQueue.withdraw, "the withdraw action"),
            (OrbitL10n.Sessions.consoleWithdrawWakeTitle, WatchWakeQueue.confirmTitle, "what the confirmation asks"),
            (OrbitL10n.Sessions.consoleKeepQueued, WatchWakeQueue.keep, "the way out of the confirmation"),
        ] {
            XCTAssertTrue(web.contains("'\(key)'"), "\(what) drifted: \(Self.webWorkspace) no longer draws \(key)")
            XCTAssertEqual(value, key, what)
            XCTAssertNotEqual(OrbitL10n(.zhHans).t(key), OrbitL10n(.en).t(key), what)
        }
    }

    // MARK: fixtures

    private func wake(_ changed: [WatchWakeTarget]) -> WatchWake {
        WatchWake(watchId: "w", kind: .matched, generation: 1, reason: nil, changedTargets: changed)
    }

    private func target(_ id: String, kind: WatchTargetKind = .task, status: String? = nil) -> WatchWakeTarget {
        WatchWakeTarget(kind: kind, id: id, status: status)
    }
}
