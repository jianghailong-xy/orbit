import Foundation
import XCTest
@testable import OrbitKit

/// The console's Watching strip is a hand-copy of the browser's (`lib/watches.ts`'s `STRIP_*`
/// constants, drawn by `WatchRelations.tsx`'s `SessionWatchStrip`). The two clients share no
/// compiler, so a sentence reworded at one end simply never appears at the other — and the strip is
/// the one place both say the same thing above a composer, so a drift is one session reading two
/// different things about the same wait.
///
/// Shaped after `WatchWakeCopyParityTests`, including the part that matters most: a missing
/// counterpart is a FAILURE and never an `XCTSkip`. A check that quietly opts out reports green on
/// exactly the day the thing it watches goes missing.
final class WatchStripCopyParityTests: XCTestCase {

    private static let webWatches = "src/web/src/lib/watches.ts"
    private static let webRelations = "src/web/src/components/WatchRelations.tsx"

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case missing(String)
        case notDeclared(what: String, file: String)

        var description: String {
            switch self {
            case .noRepo:
                return "\(WatchStripCopyParityTests.webWatches) was not found above this test file. "
                    + "OrbitKit's Watching strip is one half of a pair; if the web half moved, move "
                    + "this check with it rather than deleting it."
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
    /// waiting session won't be resumed" — is written in double quotes at the other end.
    private func flat(_ relative: String) throws -> String {
        let url = try repoRoot().appendingPathComponent(relative)
        guard FileManager.default.fileExists(atPath: url.path) else { throw ParityError.missing(relative) }
        return try String(contentsOf: url, encoding: .utf8)
            .replacingOccurrences(of: "['\"`]\\s*\\+\\s*['\"`]", with: "", options: .regularExpression)
            .replacingOccurrences(of: "=\\s*\\n\\s*(['\"])", with: "= $1", options: .regularExpression)
    }

    /// The one capture of `pattern`, or a failure naming what went missing rather than a green run
    /// comparing this end against nothing. `group` is for patterns whose group 1 is not the value —
    /// e.g. a backreferenced opening quote.
    private func capture(_ source: String, _ pattern: String, _ what: String,
                         _ file: String, group: Int = 1) throws -> String {
        let re = try NSRegularExpression(pattern: pattern, options: [.dotMatchesLineSeparators])
        guard let match = re.firstMatch(in: source, range: NSRange(source.startIndex..., in: source)),
              match.numberOfRanges > group, let range = Range(match.range(at: group), in: source) else {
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

    /// The strip's own words, declaration for declaration: the fixed title, the ways out, and the
    /// words the opened sentences are built from. Both ends compute the line from the same two
    /// shapes — `WatchSessionSummary.lineTarget` and the web's `single` — and
    /// `WatchWakeCopyParityTests` holds those together; this holds the words the strip is made of,
    /// and the fixture tests below hold the sentences built from them.
    func testTheStripsWordsAreTheBrowsersDeclarations() throws {
        let lib = try flat(Self.webWatches)
        let pairs: [(what: String, declaration: String, mine: String)] = [
            ("the strip's title", "STRIP_LABEL", WatchProjection.stripLabel),
            ("the way to a lone task", "STRIP_OPEN_TASK", WatchProjection.stripOpenTask),
            ("the way to a lone session", "STRIP_OPEN_SESSION", WatchProjection.stripOpenSession),
            ("the way to a lone landing's coordinator", "STRIP_OPEN_COORDINATOR", WatchProjection.stripOpenCoordinator),
            ("a condition neither end reads", "STRIP_UNREAD", WatchProjection.stripUnread),
            ("the unchecked line", "STRIP_NOT_CHECKED", WatchProjection.stripNotChecked),
        ]
        for pair in pairs {
            let web = try capture(lib, "const \(pair.declaration) = '(.+?)';", pair.what, Self.webWatches)
            XCTAssertEqual(pair.mine, web,
                           "\(pair.what) drifted — first is this client's, second is "
                               + "\(pair.declaration) in \(Self.webWatches).")
        }
        // The opened sentence, by how its deadline reads: one key per reading at both ends.
        for (declaration, mine) in [("STRIP_RESUMES", WatchProjection.stripResumes), ("STRIP_PAUSED", WatchProjection.stripPaused)] {
            let entry = try capture(lib, "const \(declaration) = \\{(.+?)\\} as const;", declaration, Self.webWatches)
            XCTAssertEqual(try capture(entry, "open: '(.+?)',", "\(declaration).open", Self.webWatches), mine.open)
            XCTAssertEqual(try capture(entry, "by: '(.+?)',", "\(declaration).by", Self.webWatches), mine.by)
            XCTAssertEqual(try capture(entry, "now: '(.+?)',", "\(declaration).now", Self.webWatches), mine.now)
        }
    }

    /// The sentence borrows each leaf's verbs from the browser's `LEAF_COPY` — the words its cards
    /// and editor say a condition in — so the strip reads a leaf the way the rest of the page does.
    func testTheSentencesVerbsAreTheBrowsersLeafCopy() throws {
        let lib = try flat(Self.webWatches)
        for leaf in WatchLeaf.allCases where leaf != .unknown {
            let entry = try capture(lib, "\\n  \(leaf.rawValue): \\{(.+?)\\n  \\},", "LEAF_COPY.\(leaf.rawValue)",
                                    Self.webWatches)
            let one = try capture(entry, "one: '(.+?)',", "LEAF_COPY.\(leaf.rawValue).one", Self.webWatches)
            let many = try capture(entry, "many: '(.+?)',", "LEAF_COPY.\(leaf.rawValue).many", Self.webWatches)
            // LEAF_COPY holds catalog keys: the strip draws the same keys, in the reader's language.
            let keys = try XCTUnwrap(WatchProjection.leafCopy(leaf), leaf.rawValue)
            XCTAssertEqual(keys.one, one, "\(leaf.rawValue), of one target")
            XCTAssertEqual(keys.many, many, "\(leaf.rawValue), of several")
            XCTAssertEqual(WatchProjection.stripVerb(leaf, many: false), OrbitL10n(.en).t(one), "\(leaf.rawValue), of one target")
            XCTAssertEqual(WatchProjection.stripVerb(leaf, many: true), OrbitL10n(.en).t(many), "\(leaf.rawValue), of several")
            XCTAssertEqual(WatchProjection.stripVerb(leaf, many: false, l10n: OrbitL10n(.zhHans)), OrbitL10n(.zhHans).t(one))
        }
        XCTAssertEqual(WatchProjection.stripVerb(.sessionTurnSettled, many: false), "finishes its turn")
        XCTAssertEqual(WatchProjection.stripVerb(.taskTerminal, many: true, l10n: OrbitL10n(.zhHans)), "结束")
    }

    // MARK: the sentences both ends are proved against

    private static let fixturePath = "src/shared/src/watch-strip.fixture.json"

    private struct Fixture: Decodable {
        struct Sentence: Decodable {
            let `case`: String
            let state: String
            let predicate: AnyJSON
            let targets: [String]
            let expiresAt: String
            let sentence: String
        }
        struct Stale: Decodable {
            let `case`: String
            let state: String
            let lastEvaluatedAt: String?
            let createdAt: String
            let line: String?
        }
        struct Count: Decodable {
            struct Target: Decodable {
                let kind: String
                let status: WatchTargetStatus?
            }
            let `case`: String
            let targets: [Target]
            let line: String
        }
        struct Row: Decodable {
            struct RowWatch: Decodable {
                struct Target: Decodable {
                    let id: String
                    let kind: String
                    let title: String
                    let state: String?
                    let status: WatchTargetStatus?
                }
                let state: String
                let predicate: AnyJSON
                let targets: [Target]
            }
            let `case`: String
            let watches: [RowWatch]
            let word: String
            let line: String
        }
        struct Fold: Decodable {
            struct FoldWatch: Decodable {
                struct Target: Decodable {
                    let id: String
                    let kind: String
                    let title: String
                    let state: String?
                    let status: WatchTargetStatus?
                    /// The session's `targetTask`: nil when the case leaves it out, as an older server
                    /// does, and `.some(nil)` when it says the session runs no task.
                    let task: WatchTargetTask??

                    private enum CodingKeys: String, CodingKey { case id, kind, title, state, status, task }

                    init(from decoder: Decoder) throws {
                        let c = try decoder.container(keyedBy: CodingKeys.self)
                        id = try c.decode(String.self, forKey: .id)
                        kind = try c.decode(String.self, forKey: .kind)
                        title = try c.decode(String.self, forKey: .title)
                        state = try c.decodeIfPresent(String.self, forKey: .state)
                        status = try c.decodeIfPresent(WatchTargetStatus.self, forKey: .status)
                        task = c.contains(.task) ? .some(try c.decodeIfPresent(WatchTargetTask.self, forKey: .task)) : nil
                    }
                }
                let state: String
                let predicate: AnyJSON
                let lastEvaluatedAt: String?
                let createdAt: String
                let targets: [Target]
            }
            struct Watched: Decodable, Equatable {
                let id: String
                let title: String
                let status: String?
                let running: Bool
                let queued: Bool
                let stale: Bool
            }
            let `case`: String
            let watches: [FoldWatch]
            let watchedTasks: [Watched]
            let strip: [Int]
            let taskStaleLines: [String]
            let word: String
            let line: String
        }
        let now: String
        let sentences: [Sentence]
        let stale: [Stale]
        let counts: [Count]
        let rows: [Row]
        let fold: [Fold]
        let sessionWords: [String: String]
        let sessionFacts: [SessionFacts]
        let landingWords: [String: String]
        let landingSuccess: [String]
        let openCoordinator: String
    }

    private struct SessionFacts: Decodable {
        let `case`: String
        let status: String
        let facts: [String: AnyJSON]
        let word: String
        let tone: String
    }

    /// Any JSON value, kept as the Foundation object the watch fixture is built from.
    private struct AnyJSON: Decodable {
        let value: Any
        init(from decoder: Decoder) throws {
            let c = try decoder.singleValueContainer()
            if let object = try? c.decode([String: AnyJSON].self) {
                value = object.mapValues(\.value)
            } else if let array = try? c.decode([AnyJSON].self) {
                value = array.map(\.value)
            } else if let string = try? c.decode(String.self) {
                value = string
            } else if let flag = try? c.decode(Bool.self) {
                value = flag
            } else if let number = try? c.decode(Int.self) {
                value = number
            } else {
                value = NSNull()
            }
        }
    }

    private func fixture() throws -> Fixture {
        let url = try repoRoot().appendingPathComponent(Self.fixturePath)
        guard FileManager.default.fileExists(atPath: url.path) else { throw ParityError.missing(Self.fixturePath) }
        return try JSONDecoder().decode(Fixture.self, from: Data(contentsOf: url))
    }

    private func date(_ iso: String) throws -> Date {
        try XCTUnwrap(RelativeTime.parse(iso), iso)
    }

    func testEachWatchsSentenceIsTheFixtures() throws {
        let f = try fixture()
        let now = try date(f.now)
        XCTAssertGreaterThan(f.sentences.count, 10)
        for c in f.sentences {
            let targets: [[String: Any]] = c.targets.enumerated().map { index, spec in
                let parts = spec.split(separator: ":").map(String.init)
                return WatchFixture.target("T\(index)", kind: parts[0], state: parts.count > 1 ? parts[1] : "OBSERVED")
            }
            let predicate = try XCTUnwrap(c.predicate.value as? [String: Any], c.case)
            let watch = WatchFixture.watch(state: c.state, predicate: predicate, targets: targets, expiresAt: c.expiresAt)
            XCTAssertEqual(WatchProjection.stripSentence(for: watch, now: now), c.sentence, c.case)
        }
    }

    func testTheUncheckedLineIsTheFixtures() throws {
        let f = try fixture()
        let now = try date(f.now)
        for c in f.stale {
            let watch = WatchFixture.watch(state: c.state, lastEvaluatedAt: c.lastEvaluatedAt, createdAt: c.createdAt)
            XCTAssertEqual(WatchProjection.stripStaleLine(for: watch, now: now), c.line, c.case)
        }
    }

    func testTheLinesSentenceOverSeveralTargetsIsTheFixtures() throws {
        let f = try fixture()
        for c in f.counts {
            let targets: [[String: Any]] = c.targets.enumerated().map { index, target in
                var object = WatchFixture.target("T\(index)", kind: target.kind)
                if let status = target.status {
                    object["targetStatus"] = ["status": status.status, "running": status.running, "queued": status.queued]
                }
                return object
            }
            // One watch over them all, so the line counts every one of them.
            let summary = try XCTUnwrap(WatchSessionSummary(sessionID: "S1",
                                                            watches: [WatchFixture.watch(targets: targets)]))
            XCTAssertEqual(summary.lineParts.map(\.text).joined(separator: SessionCreatedTasksCopy.separator),
                           c.line, c.case)
        }
    }

    /// A session list row over a session these watches will resume: the strip's line in one string,
    /// and the header's word its glyph says — the browser's `watchingSessions` over the same rows.
    func testASessionListRowSaysTheStripsLineAndTheHeadersWord() throws {
        let f = try fixture()
        XCTAssertGreaterThan(f.rows.count, 8)
        for c in f.rows {
            let watches = try c.watches.enumerated().map { index, w in
                let targets: [[String: Any]] = w.targets.map { t in
                    var object = WatchFixture.target(t.id, kind: t.kind, state: t.state ?? "OBSERVED")
                    object["targetTitle"] = t.title
                    if let status = t.status {
                        object["targetStatus"] = ["status": status.status, "running": status.running,
                                                  "queued": status.queued]
                    }
                    return object
                }
                let predicate = try XCTUnwrap(w.predicate.value as? [String: Any], c.case)
                return WatchFixture.watch(id: "W\(index)", state: w.state, predicate: predicate, targets: targets)
            }
            let summary = try XCTUnwrap(WatchSessionSummary(sessionID: "S1", watches: watches), c.case)
            XCTAssertEqual(summary.rowLine, c.line, c.case)
            XCTAssertEqual(summary.word, c.word, c.case)
        }
    }

    /// A task's run session is a target on that task above the composer and in the session's words:
    /// its eye on the task's row, no Watching card of its own, one target where the task and its run
    /// are both waited on — the browser's `watchedTasks`, `waitsBeyondTasks`, `taskStaleLines` and
    /// `watchingSessions` over the same cases.
    func testATasksRunSessionFoldsIntoThatTaskAsTheFixtureDoes() throws {
        let f = try fixture()
        let now = try date(f.now)
        XCTAssertGreaterThanOrEqual(f.fold.count, 5)
        for c in f.fold {
            let watches = try c.watches.enumerated().map { index, w in
                let targets: [[String: Any]] = w.targets.map { t in
                    var object = WatchFixture.target(t.id, kind: t.kind, state: t.state ?? "OBSERVED")
                    object["targetTitle"] = t.title
                    if let status = t.status {
                        object["targetStatus"] = ["status": status.status, "running": status.running,
                                                  "queued": status.queued]
                    }
                    if let task = t.task {
                        object["targetTask"] = task.map { task -> Any in
                            ["id": task.id, "title": task.title,
                             "status": ["status": task.status.status, "running": task.status.running,
                                        "queued": task.status.queued]]
                        } ?? NSNull()
                    }
                    return object
                }
                let predicate = try XCTUnwrap(w.predicate.value as? [String: Any], c.case)
                return WatchFixture.watch(id: "W\(index)", state: w.state, observer: "OBSERVER", predicate: predicate,
                                          targets: targets, lastEvaluatedAt: w.lastEvaluatedAt, createdAt: w.createdAt)
            }
            let summary = try XCTUnwrap(WatchSessionSummary(sessionID: "OBSERVER", watches: watches), c.case)
            let watched = summary.watchedTasks(now: now) { _ in nil }.map {
                Fixture.Fold.Watched(id: $0.id, title: $0.title, status: $0.standing?.status,
                                     running: $0.standing?.running ?? false, queued: $0.standing?.queued ?? false,
                                     stale: $0.stale)
            }
            XCTAssertEqual(watched, c.watchedTasks, c.case)
            XCTAssertEqual(summary.beyondTasks?.watches.map(\.id) ?? [], c.strip.map { "W\($0)" }, c.case)
            XCTAssertEqual(summary.taskStaleLines(now: now), c.taskStaleLines, c.case)
            XCTAssertEqual(summary.word, c.word, c.case)
            XCTAssertEqual(summary.rowLine, c.line, c.case)
        }
    }

    func testASessionTargetsWordIsItsHeadersGlyphs() throws {
        let f = try fixture()
        let states: [SessionRunState] = [.queued, .running, .awaitingInput, .interrupted, .succeeded, .failed, .ended]
        XCTAssertEqual(Set(f.sessionWords.keys), Set(states.map(\.rawValue)),
                       "every run state a session can be in has a word, and no other")
        for (state, word) in f.sessionWords {
            let target = WatchFixture.watch(targets: [{
                var object = WatchFixture.target("S0", kind: "SESSION")
                object["targetStatus"] = ["status": state, "running": false, "queued": false]
                return object
            }()]).targets[0]
            XCTAssertEqual(WatchProjection.stripGlyph(target)?.label, word, state)
        }
    }

    /// A session target whose standing carries its row's facts is worded as that row words it: a
    /// parked session a wake will resume says Will resume, never "Waiting for your reply" (board
    /// docs/mocks/session-display-three-states). The browser's `sessionTargetStanding`.
    func testASessionTargetWithFactsIsWordedAsItsRow() throws {
        let f = try fixture()
        XCTAssertFalse(f.sessionFacts.isEmpty)
        let tones: [String: SessionStatusGlyph.Tone] = [
            "amber": .warning, "red": .error, "grey": .neutral, "green": .success, "brand": .brand,
        ]
        for c in f.sessionFacts {
            let target = WatchFixture.watch(targets: [{
                var object = WatchFixture.target("S0", kind: "SESSION")
                var standing: [String: Any] = c.facts.mapValues(\.value)
                standing["status"] = c.status
                standing["running"] = c.status == "RUNNING"
                standing["queued"] = c.status == "QUEUED"
                object["targetStatus"] = standing
                return object
            }()]).targets[0]
            let glyph = WatchProjection.stripGlyph(target)
            XCTAssertEqual(glyph?.label, c.word, c.case)
            XCTAssertEqual(glyph?.tone, tones[c.tone], c.case)
        }
    }

    /// A landing target says how its landing stands, never "Waiting for your reply": its run state
    /// is AWAITING_INPUT for as long as it is open (board docs/mocks/watch-target-landing-word).
    func testALandingTargetsWordIsItsLandings() throws {
        let f = try fixture()
        // This end holds catalog keys; drawn in English they are the fixture's words.
        XCTAssertEqual(WatchProjection.landingWords.mapValues { OrbitL10n(.en).t($0) }, f.landingWords)
        XCTAssertEqual(WatchProjection.landingSuccess, Set(f.landingSuccess))
        XCTAssertEqual(OrbitL10n(.en).t(WatchProjection.stripOpenCoordinator), f.openCoordinator)
        XCTAssertEqual(OrbitL10n(.zhHans).t(WatchProjection.stripOpenCoordinator), "打开协调者 ›")
        for (settled, word) in f.landingWords {
            let target = WatchFixture.watch(targets: [{
                var object = WatchFixture.target("S0", kind: "SESSION")
                object["targetStatus"] = ["status": "AWAITING_INPUT", "running": false, "queued": false]
                let settledAs: Any = settled == "OPEN" ? NSNull() : settled
                object["targetLanding"] = ["settledAs": settledAs, "coordinatorSessionId": "C0"] as [String: Any]
                return object
            }()]).targets[0]
            let glyph = WatchProjection.stripGlyph(target)
            XCTAssertEqual(glyph?.label, word, settled)
            XCTAssertEqual(glyph?.tone, f.landingSuccess.contains(settled) ? .success : .neutral, settled)
            XCTAssertEqual(target.targetLanding?.coordinatorSessionId, "C0")
        }
    }

    /// The word the console header says over a session a watch will bring back — the strip's own
    /// heading, counted out over what is being watched.
    ///
    /// This is the drift that made the pair worth extending: this client has read such a session as
    /// Watching since `SessionHeader.statusWord`, while the browser went on saying "Waiting for your
    /// reply" over the same session, because nothing compared the two ends' headers. Its words are
    /// `WATCHING_WORDS` in the browser; this end builds them in `WatchSessionSummary.word`, so what
    /// is compared here is what this client actually says and not a second copy of the literals.
    func testTheHeaderWordForASessionParkedOnAWatchIsTheBrowsersWord() throws {
        let lib = try flat(Self.webWatches)
        // WATCHING_WORDS holds one plural catalog key per reading; this end draws the same keys.
        let words = try capture(lib, "export const WATCHING_WORDS = \\{(.+?)\\} as const;", "WATCHING_WORDS",
                                Self.webWatches)
        let targets = try capture(words, "targets: '(.+?)',", "the header's word for the targets", Self.webWatches)
        let paused = try capture(words, "paused: '(.+?)',", "the header's word for a paused wait", Self.webWatches)
        XCTAssertEqual(targets, OrbitL10n.Projects.watchHeaderTargets)
        XCTAssertEqual(paused, OrbitL10n.Projects.watchHeaderPaused)
        XCTAssertTrue(lib.contains("t(WATCHING_WORDS.targets, { count: targets.size })"))
        XCTAssertTrue(lib.contains("t(WATCHING_WORDS.paused, { count: observing.length })"))

        XCTAssertEqual(WatchProjection.watchingLabel(targets: 1), "Watching 1 target",
                       "the word over a session watching one target drifted from \(Self.webWatches).")
        XCTAssertEqual(WatchProjection.watchingLabel(targets: 7), "Watching 7 targets",
                       "the word over a session watching several targets drifted from \(Self.webWatches).")
        XCTAssertEqual(WatchProjection.watchingLabel(targets: 7, l10n: OrbitL10n(.zhHans)), "正在监控 7 个目标")

        let onePaused = try XCTUnwrap(WatchSessionSummary(
            sessionID: "S1", watches: [WatchFixture.watch(id: "W1", state: "PAUSED")]))
        XCTAssertEqual(onePaused.word, "Watch paused", "the word over a session whose one watch is paused drifted.")
        // Chinese has no `one` plural category (CLDR), so one paused watch is counted like several.
        XCTAssertEqual(onePaused.word(l10n: OrbitL10n(.zhHans)), "1 个监控已暂停")
        let twoPaused = try XCTUnwrap(WatchSessionSummary(sessionID: "S1", watches: [
            WatchFixture.watch(id: "W1", state: "PAUSED"),
            WatchFixture.watch(id: "W2", state: "PAUSED"),
        ]))
        XCTAssertEqual(twoPaused.word, "2 watches paused", "the word over a session whose watches are all paused drifted.")
        XCTAssertEqual(twoPaused.word(l10n: OrbitL10n(.zhHans)), "2 个监控已暂停")
    }
}
