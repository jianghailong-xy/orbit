import Foundation
import XCTest
@testable import OrbitKit

/// The two clients write the same words on the "Tasks created here" card, and this is the tripwire
/// that keeps them doing it.
///
/// `src/shared/src/session-created-tasks.fixture.json` is the contract: `@orbit/shared` proves the
/// browser's words against it (`sessionCreatedTasks.spec.ts`), and this file proves this client's,
/// case by case. The two ends share no compiler, so a sentence reworded at one of them would
/// otherwise simply never appear at the other.
///
/// Shaped after `OrbitLinkCopyParityTests`, including the part that matters most: a missing fixture
/// is a FAILURE and never an `XCTSkip`. A check that quietly opts out reports green on exactly the
/// day the thing it watches goes missing.
final class SessionCreatedTasksCopyParityTests: XCTestCase {

    private static let fixturePath = "src/shared/src/session-created-tasks.fixture.json"

    private enum ParityError: Error, CustomStringConvertible {
        case noRepo
        case unreadable(String)

        var description: String {
            switch self {
            case .noRepo:
                return "\(SessionCreatedTasksCopyParityTests.fixturePath) was not found above this "
                    + "test file. It is the set of cases this client shares with the web client — "
                    + "if it moved, point this check at its new home rather than deleting it."
            case .unreadable(let why):
                return "the shared fixture is not readable as its own format: \(why)"
            }
        }
    }

    private struct Fixture: Decodable {
        let copy: [String: String]
        let singleNamesTheTask: Bool
        let countLine: [CountLineCase]
        let card: [CardCase]
        let band: [BandCase]
    }

    /// `sessionTaskBand(sessionTaskCard(created, watched))` → the collapsed line past one row, or nil.
    private struct BandCase: Decodable {
        struct Created: Decodable {
            struct Item: Decodable {
                let id: String
                let status: String
                let running: Bool
                let queued: Bool
                let createdAt: String
            }
            let running: Int
            let failed: Int
            let done: Int
            let total: Int
            let items: [Item]
        }
        struct Band: Decodable, Equatable {
            let failed: Int
            let text: String
            let row: String
        }
        let name: String
        let created: Created?
        let watched: [CardCase.Watched]
        let band: Band?
    }

    /// `sessionTaskCard(created, watched)` → the card, or nil for none.
    private struct CardCase: Decodable {
        struct Created: Decodable {
            struct Item: Decodable {
                let id: String
                let status: String
                let running: Bool
                let queued: Bool
                let replaces: String?
            }
            let running: Int
            let failed: Int
            let done: Int
            let total: Int
            let items: [Item]
        }
        struct Watched: Decodable {
            let id: String
            let status: String?
            let running: Bool
            let queued: Bool
            let stale: Bool
        }
        struct Card: Decodable, Equatable {
            struct Row: Decodable, Equatable {
                let id: String
                let watched: Bool
                let stale: Bool
                let elsewhere: Bool
            }
            struct Counts: Decodable, Equatable {
                let running: Int
                let failed: Int
                let done: Int
                let total: Int
            }
            let rows: [Row]
            let counts: Counts
            let watching: Int
            let stale: Bool
        }
        let name: String
        let created: Created?
        let watched: [Watched]
        let card: Card?
    }

    private struct CountLineCase: Decodable, CustomStringConvertible {
        let running: Int
        let failed: Int
        let done: Int
        let total: Int
        let text: String

        var description: String { "running \(running), failed \(failed), done \(done)/\(total)" }
    }

    /// The repo root, found by walking up from this file until the fixture is under foot. Not a
    /// fixed number of `..` hops: how deep this file sits is not the thing being asserted.
    private func repoRoot() throws -> URL {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            if FileManager.default.fileExists(atPath: dir.appendingPathComponent(Self.fixturePath).path) {
                return dir
            }
            dir = dir.deletingLastPathComponent()
        }
        // Deliberately a failure and not an `XCTSkip`, for the reason in the type's note above.
        throw ParityError.noRepo
    }

    private func fixture() throws -> Fixture {
        let url = try repoRoot().appendingPathComponent(Self.fixturePath)
        guard let data = FileManager.default.contents(atPath: url.path) else {
            throw ParityError.unreadable("\(Self.fixturePath) has no contents")
        }
        do {
            return try JSONDecoder().decode(Fixture.self, from: data)
        } catch {
            throw ParityError.unreadable(String(describing: error))
        }
    }

    private func row(_ id: String, running: Bool = false) -> SessionCreatedTaskRow {
        SessionCreatedTaskRow(id: id, title: "Task \(id)", status: "OPEN", running: running,
                              queued: false, createdAt: "2026-09-25T02:12:44.959Z", projectId: nil,
                              replaces: nil)
    }

    // MARK: the words

    /// Key for key, both ways: a word added at either end without its counterpart is one short here,
    /// and a word reworded at either end is a different word here.
    func testTheWordsAreTheFixturesWords() throws {
        let theirs = try fixture().copy
        let mine: [String: String] = [
            "title": SessionCreatedTasksCopy.title,
            "openProject": SessionCreatedTasksCopy.openProject,
            "replacesPrefix": SessionCreatedTasksCopy.replacesPrefix,
            "createdInChip": SessionCreatedTasksCopy.createdInChip,
            "elsewhere": SessionCreatedTasksCopy.elsewhere,
        ]
        XCTAssertEqual(Set(theirs.keys), Set(mine.keys),
                       "the fixture's words and this client's are not the same set of words")
        for (key, word) in mine.sorted(by: { $0.key < $1.key }) {
            XCTAssertEqual(theirs[key], word, "copy.\(key) drifted")
        }
    }

    /// The two words that are followed by a value are followed by it directly.
    func testTheWordsBeforeAValueRunStraightIntoIt() throws {
        let theirs = try fixture().copy
        let replaced = "修复 token 过期后登录重定向循环"
        XCTAssertEqual(SessionCreatedTasksCopy.replaces(replaced), (theirs["replacesPrefix"] ?? "") + replaced)
        XCTAssertEqual(SessionCreatedTasksCopy.createdIn("会话任务显示在停车栏"),
                       (theirs["createdInChip"] ?? "") + "会话任务显示在停车栏")
    }

    // MARK: the sentence

    func testEveryCountLineCaseIsTheSentenceThisClientWrites() throws {
        let cases = try fixture().countLine
        XCTAssertFalse(cases.isEmpty, "the fixture has no countLine cases, so this check checks nothing")
        for c in cases {
            XCTAssertEqual(SessionCreatedTasksCopy.countLine(running: c.running, failed: c.failed,
                                                             done: c.done, total: c.total),
                           c.text, "\(c)")
        }
    }

    /// What the collapsed row actually draws for a response carrying those counts: the same
    /// sentence, put together from parts, with the failed count — and only it — the part in red.
    func testTheCollapsedRowWritesTheFixturesSentence() throws {
        for c in try fixture().countLine {
            let tasks = SessionCreatedTasks(total: c.total, running: c.running, failed: c.failed,
                                            done: c.done,
                                            items: (0..<min(c.total, 20)).map { row("t\($0)") },
                                            projects: [])
            guard case .counted(let parts) = SessionCreatedTasksCopy.line(tasks) else {
                XCTFail("\(c): a response with \(c.total) rows writes its sentence")
                continue
            }
            XCTAssertEqual(parts.map(\.text).joined(separator: SessionCreatedTasksCopy.separator),
                           c.text, "\(c)")
            XCTAssertEqual(parts.filter(\.failed).map(\.text),
                           c.failed > 0 ? ["\(c.failed) failed"] : [], "\(c)")
        }
    }

    /// " · ": U+00B7 between two spaces, as the fixture spells it out — not a bullet, not a period.
    func testTheJointIsTheMiddleDotBetweenTwoSpaces() throws {
        XCTAssertEqual(SessionCreatedTasksCopy.separator.unicodeScalars.map(\.value), [0x20, 0xB7, 0x20])
        let joined = try fixture().countLine.filter { $0.running > 0 && $0.failed > 0 }
        XCTAssertFalse(joined.isEmpty, "the fixture has no case with all three parts")
        for c in joined {
            XCTAssertEqual(c.text.components(separatedBy: SessionCreatedTasksCopy.separator).count, 3,
                           "\(c)")
        }
    }

    // MARK: one row, and none

    /// One row names its task and shows its pill instead of counting it; no rows is no card.
    func testOneRowNamesItsTaskAndNoRowsIsNoCard() throws {
        let fixture = try fixture()
        XCTAssertEqual(SessionCreatedTasksCopy.singleNamesTheTask, fixture.singleNamesTheTask)

        let only = row("t1", running: true)
        let one = SessionCreatedTasks(total: 1, running: 1, failed: 0, done: 0, items: [only],
                                      projects: [])
        if fixture.singleNamesTheTask {
            XCTAssertEqual(SessionCreatedTasksCopy.line(one), .single(only))
        } else {
            XCTAssertEqual(SessionCreatedTasksCopy.line(one),
                           .counted(SessionCreatedTasksCopy.countParts(running: 1, failed: 0,
                                                                       done: 0, total: 1)))
        }

        let none = SessionCreatedTasks(total: 0, running: 0, failed: 0, done: 0, items: [],
                                       projects: [])
        XCTAssertEqual(SessionCreatedTasksCopy.line(none), .hidden)

        // Two rows are counted, even when the sentence is short.
        let two = SessionCreatedTasks(total: 2, running: 0, failed: 0, done: 2,
                                      items: [row("t1"), row("t2")], projects: [])
        XCTAssertEqual(SessionCreatedTasksCopy.line(two),
                       .counted([SessionCreatedTasksCopy.CountPart(text: "2/2 done", failed: false)]))
    }

    // MARK: the card: created, and watched

    func testEveryCardCaseIsTheCardThisClientDraws() throws {
        let cases = try fixture().card
        XCTAssertFalse(cases.isEmpty, "the fixture has no card cases, so this check checks nothing")
        for c in cases {
            let created = c.created.map { created in
                SessionCreatedTasks(
                    total: created.total, running: created.running, failed: created.failed, done: created.done,
                    items: created.items.map { item in
                        SessionCreatedTaskRow(id: item.id, title: "Task \(item.id)", status: item.status,
                                              running: item.running, queued: item.queued,
                                              createdAt: "2026-10-07T00:00:00.000Z", projectId: nil,
                                              replaces: item.replaces.map {
                                                  SessionCreatedTasks.Named(id: $0, title: "Task \($0)")
                                              })
                    },
                    projects: [])
            }
            let watched = c.watched.map { task in
                SessionWatchedTask(id: task.id, title: "Task \(task.id)",
                                   standing: task.status.map {
                                       WatchTargetStatus(status: $0, running: task.running, queued: task.queued)
                                   },
                                   stale: task.stale)
            }
            let card = SessionTaskCard(created: created, watched: watched).map { card in
                CardCase.Card(
                    rows: card.rows.map {
                        .init(id: $0.id, watched: $0.watched, stale: $0.stale, elsewhere: $0.createdAt == nil)
                    },
                    counts: .init(running: card.running, failed: card.failed, done: card.done, total: card.total),
                    watching: card.watching, stale: card.stale)
            }
            XCTAssertEqual(card, c.card, c.name)
        }
    }

    // MARK: the band: the collapsed line, as the Agents line says it

    func testEveryBandCaseIsTheLineThisClientWrites() throws {
        let cases = try fixture().band
        XCTAssertFalse(cases.isEmpty, "the fixture has no band cases, so this check checks nothing")
        for c in cases {
            let created = c.created.map { created in
                SessionCreatedTasks(
                    total: created.total, running: created.running, failed: created.failed, done: created.done,
                    items: created.items.map { item in
                        SessionCreatedTaskRow(id: item.id, title: "Task \(item.id)", status: item.status,
                                              running: item.running, queued: item.queued,
                                              createdAt: item.createdAt, projectId: nil, replaces: nil)
                    },
                    projects: [])
            }
            let watched = c.watched.map { task in
                SessionWatchedTask(id: task.id, title: "Task \(task.id)",
                                   standing: task.status.map {
                                       WatchTargetStatus(status: $0, running: task.running, queued: task.queued)
                                   },
                                   stale: task.stale)
            }
            let band = SessionTaskCard(created: created, watched: watched)?.band.map {
                BandCase.Band(failed: $0.failed, text: $0.text, row: $0.row.id)
            }
            XCTAssertEqual(band, c.band, c.name)
        }
    }

    // MARK: the catalog keys, and Simplified Chinese

    private func source(_ relative: String) throws -> String {
        try String(contentsOf: try repoRoot().appendingPathComponent(relative), encoding: .utf8)
    }

    /// The fixture holds the English; the words themselves come from the same catalog keys at both
    /// ends: the browser's strip, its shared sentence, the Tasks page's chip, and this client's copy.
    func testBothEndsDrawTheWordsFromTheSameCatalogKeys() throws {
        let web = try source("src/web/src/components/SessionCreatedTasksStrip.tsx")
            + source("src/shared/src/sessionCreatedTasks.ts") + source("src/web/src/pages/TaskListView.tsx")
        let swift = try source("src/macos/OrbitKit/Sources/OrbitKit/App/SessionCreatedTasksCopy.swift")
        for key in ["sessions.transcriptTasks", "sessions.transcriptTasksOpenProject", "sessions.transcriptTasksElsewhere",
                    "sessions.transcriptTasksWatching", "sessions.transcriptTasksReplaces", "sessions.displayCountRunning",
                    "sessions.displayCountFailed", "sessions.transcriptTasksDone", "projects.listCreatedIn"] {
            let parts = key.split(separator: ".")
            let swiftKey = "OrbitL10n.\(parts[0].prefix(1).uppercased() + parts[0].dropFirst()).\(parts[1])"
            XCTAssertTrue(web.contains("'\(key)'"), "the web's Tasks card is missing \(key)")
            XCTAssertTrue(swift.contains(swiftKey), "SessionCreatedTasksCopy.swift is missing \(swiftKey)")
        }
    }

    func testTheCardRendersInSimplifiedChinese() throws {
        let l10n = OrbitL10n(.zhHans)
        let zh = SessionCreatedTasksCopy.Words(l10n)
        for (chinese, english) in [(zh.title, SessionCreatedTasksCopy.title),
                                   (zh.openProject, SessionCreatedTasksCopy.openProject),
                                   (zh.elsewhere, SessionCreatedTasksCopy.elsewhere),
                                   (zh.replaces("x"), SessionCreatedTasksCopy.replaces("x")),
                                   (zh.createdIn("x"), SessionCreatedTasksCopy.createdIn("x"))] {
            XCTAssertNotEqual(chinese, english)
        }
        XCTAssertEqual(SessionCreatedTasksCopy.countLine(running: 2, failed: 1, done: 4, total: 8, l10n: l10n),
                       [l10n.t(OrbitL10n.Sessions.displayCountRunning, ["count": "2"]),
                        l10n.t(OrbitL10n.Sessions.displayCountFailed, ["count": "1"]),
                        l10n.t(OrbitL10n.Sessions.transcriptTasksDone, ["done": "4", "total": "8"])]
                           .joined(separator: SessionCreatedTasksCopy.separator))
        let created = SessionCreatedTasks(total: 3, running: 2, failed: 1, done: 0,
                                          items: [row("t1", running: true), row("t2", running: true), row("t3")],
                                          projects: [])
        let card = try XCTUnwrap(SessionTaskCard(created: created, watched: [], l10n: l10n))
        let band = try XCTUnwrap(card.band(l10n: l10n))
        XCTAssertEqual(band.failedPart, l10n.t(OrbitL10n.Sessions.displayCountFailed, ["count": "1"]))
        XCTAssertTrue(band.text.hasPrefix(l10n.t(OrbitL10n.Sessions.displayCountRunning, ["count": "2"])))
        XCTAssertEqual(card.rows.first { $0.id == "t3" }?.pill?.label, l10n.t(OrbitL10n.Common.statusOpen))
        XCTAssertEqual(card.rows.first { $0.id == "t1" }?.pill?.label, l10n.t(OrbitL10n.Common.running))
        XCTAssertNotEqual(l10n.t(OrbitL10n.Common.statusOpen), "Open")
        // English, through the default, is still the fixture's.
        XCTAssertEqual(SessionTaskCard(created: created, watched: [])?.band?.failedPart, "1 failed")
    }
}
