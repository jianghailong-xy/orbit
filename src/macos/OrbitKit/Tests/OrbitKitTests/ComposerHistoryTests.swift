import Foundation
import XCTest
@testable import OrbitKit

final class ComposerHistoryTests: XCTestCase {
    private func makeDefaults() -> (UserDefaults, String) {
        let suite = "orbit.tests.composerHistory.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        return (defaults, suite)
    }

    func testStoreIsolatesSessionsDeduplicatesConsecutiveAndCapsAt100() {
        let (defaults, suite) = makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = ComposerHistoryStore(defaults: defaults)

        store.push(sessionID: "", entry: "ignored")
        store.push(sessionID: "s1", entry: "   \n  ")
        XCTAssertEqual(store.load(sessionID: "s1"), [])

        store.push(sessionID: "s1", entry: "  first  ")
        store.push(sessionID: "s1", entry: "first") // consecutive duplicate skipped
        store.push(sessionID: "s1", entry: "second")
        store.push(sessionID: "s1", entry: "first") // non-consecutive kept
        store.push(sessionID: "s1", text: "ls -la", shell: true)
        store.push(sessionID: "s1", text: "!pwd", shell: true)
        store.push(sessionID: "s2", entry: "other session")

        XCTAssertEqual(store.load(sessionID: "s1"), ["first", "second", "first", "!ls -la", "!pwd"])
        XCTAssertEqual(store.load(sessionID: "s2"), ["other session"])

        // Cap at 100 entries, dropping oldest.
        for i in 1...120 {
            store.push(sessionID: "capped", entry: "msg-\(i)")
        }
        let capped = store.load(sessionID: "capped")
        XCTAssertEqual(capped.count, ComposerHistoryStore.maxEntries)
        XCTAssertEqual(capped.first, "msg-21")
        XCTAssertEqual(capped.last, "msg-120")
    }

    func testStoreNormalizesBase62AndUUIDSessionIDs() throws {
        let (defaults, suite) = makeDefaults()
        defer { defaults.removePersistentDomain(forName: suite) }
        let store = ComposerHistoryStore(defaults: defaults)

        let uuid = "0195a3c0-1234-7000-8000-000000000001"
        let base62 = PublicID.toPublic(uuid)
        store.push(sessionID: uuid, entry: "from uuid")
        store.push(sessionID: base62, entry: "from base62")

        XCTAssertEqual(store.load(sessionID: uuid), ["from uuid", "from base62"])
        XCTAssertEqual(store.load(sessionID: base62), ["from uuid", "from base62"])
    }

    func testTranscriptExtractionExcludesOrbitCardsAndFailedTurnsAndKeepsShellAndOriginalText() {
        let user1 = UserBubble(id: "u1", text: "hello world", pending: false)
        let orbitCard = UserBubble(id: "u2", text: "Task brief", pending: false, authoredByOrbit: true)
        var failed = UserBubble(id: "u3", text: "never sent", pending: false)
        failed.notSentReason = "Offline"
        let shell = UserBubble(id: "u4", text: "git status", pending: false, shell: true)
        let translated = UserBubble(
            id: "u5",
            text: "Translated English",
            pending: false,
            translation: TurnTranslation(
                state: .done,
                from: .zhHans,
                original: "原始中文消息"
            )
        )
        let dup = UserBubble(id: "u6", text: "Translated English", pending: false, translation: translated.translation)
        let user2 = UserBubble(id: "u7", text: "follow up", pending: false)

        let items: [TranscriptItem] = [
            .user(user1),
            .user(orbitCard),
            .user(failed),
            .user(shell),
            .user(translated),
            .user(dup),
            .user(user2),
        ]

        XCTAssertEqual(
            ComposerHistory.transcriptEntries(from: items),
            ["hello world", "!git status", "原始中文消息", "follow up"]
        )
    }

    func testMergeCombinesLocalStoreAndTranscriptChronologically() {
        // Empty stored -> transcript fallback (existing session opened on macOS).
        XCTAssertEqual(
            ComposerHistory.merge(stored: [], transcript: ["a", "b"]),
            ["a", "b"]
        )
        // Empty transcript -> stored history.
        XCTAssertEqual(
            ComposerHistory.merge(stored: ["a", "b"], transcript: []),
            ["a", "b"]
        )
        // Transcript holds only the tail page of what local history recorded.
        XCTAssertEqual(
            ComposerHistory.merge(stored: ["a", "b", "c", "d"], transcript: ["c", "d"]),
            ["a", "b", "c", "d"]
        )
        // Transcript includes older prompts sent on another client before local history.
        XCTAssertEqual(
            ComposerHistory.merge(stored: ["c"], transcript: ["a", "b", "c"]),
            ["a", "b", "c"]
        )
        // Partial overlap: older local prompt + newer prompt sent on web.
        XCTAssertEqual(
            ComposerHistory.merge(stored: ["a", "b", "c"], transcript: ["b", "c", "d"]),
            ["a", "b", "c", "d"]
        )
        // Partial overlap: older web prompts + newer local prompt.
        XCTAssertEqual(
            ComposerHistory.merge(stored: ["c", "d"], transcript: ["a", "b", "c"]),
            ["a", "b", "c", "d"]
        )
        // Disjoint fallback appends transcript after stored.
        XCTAssertEqual(
            ComposerHistory.merge(stored: ["a"], transcript: ["b", "c"]),
            ["a", "b", "c"]
        )
    }

    func testNavigatorStepsUpAndDownStashesDraftAndParksCaret() {
        var nav = ComposerHistoryNavigator()
        let history = ["Earlier prompt", "Earlier prompt\nwith a second line"]

        // Down before any recall is a no-op.
        let emptyCaret = EditableTextCaret(textLength: 0, selectionLocation: 0, selectionLength: 0)
        XCTAssertNil(nav.step(.next, currentText: "", caret: emptyCaret, history: history))

        // Up stashes current draft and fills newest entry with caret at start.
        let draftCaret = EditableTextCaret(textLength: 5, selectionLocation: 5, selectionLength: 0)
        let first = nav.step(.previous, currentText: "draft", caret: draftCaret, history: history)
        XCTAssertEqual(first, .init(text: "Earlier prompt\nwith a second line", caretPosition: .start))

        // Caret parked at start (0) is on first line -> Up steps to older entry.
        let startCaret = EditableTextCaret(textLength: 33, selectionLocation: 0, selectionLength: 0)
        let second = nav.step(.previous, currentText: "Earlier prompt\nwith a second line", caret: startCaret, history: history)
        XCTAssertEqual(second, .init(text: "Earlier prompt", caretPosition: .start))

        // Repeating Up at oldest stays clamped at index 0.
        let clamped = nav.step(.previous, currentText: "Earlier prompt", caret: EditableTextCaret(textLength: 14, selectionLocation: 0, selectionLength: 0), history: history)
        XCTAssertEqual(clamped, .init(text: "Earlier prompt", caretPosition: .start))

        // Down steps forward with caret at end.
        let forward = nav.step(.next, currentText: "Earlier prompt", caret: EditableTextCaret(textLength: 14, selectionLocation: 0, selectionLength: 0), history: history)
        XCTAssertEqual(forward, .init(text: "Earlier prompt\nwith a second line", caretPosition: .end))

        // Down on first line of multi-line entry yields to normal cursor movement.
        XCTAssertNil(nav.step(.next, currentText: "Earlier prompt\nwith a second line", caret: startCaret, history: history))

        // Down on last line (caret at end) restores stashed draft and exits recall.
        let endCaret = EditableTextCaret(textLength: 33, selectionLocation: 33, selectionLength: 0)
        let restored = nav.step(.next, currentText: "Earlier prompt\nwith a second line", caret: endCaret, history: history)
        XCTAssertEqual(restored, .init(text: "draft", caretPosition: .end))
        XCTAssertNil(nav.index)
        XCTAssertNil(nav.step(.next, currentText: "draft", caret: draftCaret, history: history))
    }

    func testNavigatorRespectsMultilineCaretSelectionIMEAndEdits() {
        var nav = ComposerHistoryNavigator()
        let history = ["one", "two"]

        // Multi-line draft: Up blocked on line 2, allowed on line 1.
        let multiline = "第一行🙂\n第二行"
        let utf16Len = (multiline as NSString).length
        let line2Caret = EditableTextCaret(textLength: utf16Len, selectionLocation: utf16Len, selectionLength: 0)
        XCTAssertNil(nav.step(.previous, currentText: multiline, caret: line2Caret, history: history))

        // Active selection blocks Up.
        let selectedCaret = EditableTextCaret(textLength: utf16Len, selectionLocation: 0, selectionLength: 2)
        XCTAssertNil(nav.step(.previous, currentText: multiline, caret: selectedCaret, history: history))

        // Active IME composition blocks Up.
        let imeCaret = EditableTextCaret(textLength: utf16Len, selectionLocation: 0, selectionLength: 0, hasMarkedText: true)
        XCTAssertNil(nav.step(.previous, currentText: multiline, caret: imeCaret, history: history))

        // Caret on line 1 (after CJK + surrogate-pair emoji) recalls newest.
        let line1End = ("第一行🙂" as NSString).length
        let line1Caret = EditableTextCaret(textLength: utf16Len, selectionLocation: line1End, selectionLength: 0)
        XCTAssertEqual(
            nav.step(.previous, currentText: multiline, caret: line1Caret, history: history),
            .init(text: "two", caretPosition: .start)
        )

        // Matching onChange keeps recall active; editing exits recall.
        nav.noteTextChanged("two")
        XCTAssertEqual(nav.index, 1)
        nav.noteTextChanged("two edited")
        XCTAssertNil(nav.index)

        // Next Up starts fresh from the edited draft.
        let editedCaret = EditableTextCaret(textLength: 10, selectionLocation: 10, selectionLength: 0)
        XCTAssertEqual(
            nav.step(.previous, currentText: "two edited", caret: editedCaret, history: history),
            .init(text: "two", caretPosition: .start)
        )
        XCTAssertEqual(nav.stashedDraft, "two edited")
    }

    func testMacComposerHistoryWiring() throws {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        var root: URL?
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")
            if FileManager.default.fileExists(atPath: candidate.path) {
                root = dir
                break
            }
            dir = dir.deletingLastPathComponent()
        }
        let repoRoot = try XCTUnwrap(root)
        let composer = try String(
            contentsOf: repoRoot.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift"),
            encoding: .utf8
        )
        let console = try String(
            contentsOf: repoRoot.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp/ConsoleModel.swift"),
            encoding: .utf8
        )
        let platform = try String(
            contentsOf: repoRoot.appendingPathComponent("src/macos/OrbitApp/Sources/OrbitApp/Platform.swift"),
            encoding: .utf8
        )

        XCTAssertTrue(composer.contains(".onMacComposerHistoryArrow("))
        XCTAssertTrue(composer.contains("console.noteComposerTextChanged(console.composerText)"))
        XCTAssertTrue(composer.contains("console.resetComposerHistoryNavigation()"))
        XCTAssertTrue(console.contains("func stepComposerHistory("))
        XCTAssertTrue(console.contains("composerHistoryStore.push("))
        XCTAssertTrue(platform.contains("enum MacComposerHistoryKeyHandling"))
    }
}
