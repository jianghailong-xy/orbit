import Foundation
import XCTest
@testable import OrbitKit

/// The engine's guess at the next message (docs/prompt-suggestions-design.md): how the transcript
/// keeps it, when the composer offers it, the account switch that turns it off — and, since SwiftUI
/// does not exist on this platform, that the composer is still wired to all three (asserted over the
/// source, as `ComposerHandoffWiringTests` does).
final class PromptSuggestionTests: XCTestCase {

    private func event(_ seq: Int, _ type: RunEventType, _ payload: [String: JSONValue] = [:],
                       turn: String? = "turn-1") -> RunEvent {
        RunEvent(seq: seq, type: type, turnId: turn, payload: .object(payload))
    }

    private func folded(_ events: [RunEvent]) -> TranscriptState {
        var reducer = TranscriptReducer()
        for ev in events { reducer.apply(ev) }
        return reducer.state
    }

    private var turn: [RunEvent] {
        [
            event(1, .user, ["text": .string("fix the flaky socket test")]),
            event(2, .assistant, ["text": .string("Fixed: the retry now waits for the socket.")]),
            event(3, .turnEnd, ["subtype": .string("success")]),
        ]
    }

    // MARK: - The transcript

    func testTheSuggestionAfterATurnIsKeptAndDrawsNoRow() {
        let state = folded(turn + [event(4, .promptSuggestion, ["text": .string("  run the tests \n"),
                                                                 "source": .string("engine")])])
        XCTAssertEqual(state.promptSuggestion, "run the tests")
        XCTAssertEqual(folded(turn).items, state.items, "a suggestion is never a transcript row")
    }

    func testAnythingSaidAfterItTakesItAway() {
        let suggested = turn + [event(4, .promptSuggestion, ["text": .string("run the tests")])]
        XCTAssertNil(folded(suggested + [event(5, .user, ["text": .string("ship it")], turn: "turn-2")])
                        .promptSuggestion, "a message — from this device or another")
        XCTAssertNil(folded(suggested + [event(5, .turnEnd, ["subtype": .string("success")], turn: nil)])
                        .promptSuggestion, "a newer turn ending, one the engine started itself included")
        XCTAssertEqual(folded(suggested + [event(5, .system, ["subtype": .string("status")], turn: nil)])
                        .promptSuggestion, "run the tests", "an event that says nothing about turns leaves it")
    }

    func testAnEmptyGuessIsNoSuggestion() {
        XCTAssertNil(folded(turn + [event(4, .promptSuggestion, ["text": .string("   ")])]).promptSuggestion)
        XCTAssertNil(folded(turn + [event(4, .promptSuggestion, [:])]).promptSuggestion)
    }

    /// A cached session written before the field existed still opens, with nothing on offer.
    func testASnapshotFromBeforeTheFieldStillDecodes() throws {
        var state = folded(turn + [event(4, .promptSuggestion, ["text": .string("run the tests")])])
        let roundTrip = try JSONDecoder().decode(TranscriptState.self, from: JSONEncoder().encode(state))
        XCTAssertEqual(roundTrip.promptSuggestion, "run the tests")
        state.promptSuggestion = nil
        var older = try XCTUnwrap(JSONSerialization.jsonObject(with: JSONEncoder().encode(state)) as? [String: Any])
        older.removeValue(forKey: "promptSuggestion")
        let decoded = try JSONDecoder().decode(TranscriptState.self,
                                               from: JSONSerialization.data(withJSONObject: older))
        XCTAssertNil(decoded.promptSuggestion)
        XCTAssertEqual(decoded.items, state.items)
    }

    // MARK: - When the composer offers it

    private func offered(_ suggestion: String? = "run the tests", session: SessionRunState? = .awaitingInput,
                         generating: Bool = false, stream: RunStatus = .awaitingInput,
                         hasText: Bool = false, hasAttachments: Bool = false, replying: Bool = false,
                         waitingOnReader: Bool = false, sendable: Bool = true, heldTurns: Bool = false) -> String? {
        ComposerLogic.offeredPromptSuggestion(suggestion, session: session, generating: generating, stream: stream,
                                              hasText: hasText, hasAttachments: hasAttachments, replying: replying,
                                              waitingOnReader: waitingOnReader, sendable: sendable, heldTurns: heldTurns)
    }

    func testAnIdleEmptyBoxOffersIt() {
        XCTAssertEqual(offered(), "run the tests")
        XCTAssertEqual(offered(session: .interrupted), "run the tests", "a stopped turn: carry on is a fair guess")
        XCTAssertEqual(offered(session: .succeeded), "run the tests", "a finished run resumes on send")
        XCTAssertEqual(offered(session: nil, stream: .awaitingInput), "run the tests",
                       "the stream decides only until the record is loaded")
    }

    func testItIsHeldBackWheneverSomethingElseComesFirst() {
        XCTAssertNil(offered(nil))
        XCTAssertNil(offered(session: .running), "a turn is in flight")
        XCTAssertNil(offered(session: .queued), "a message is waiting for the runner")
        XCTAssertNil(offered(generating: true), "the engine is running a turn of its own")
        XCTAssertNil(offered(session: .failed), "a failed run's own card says what next")
        XCTAssertNil(offered(session: nil, stream: .running))
        XCTAssertNil(offered(hasText: true), "something is typed")
        XCTAssertNil(offered(hasAttachments: true), "something is staged")
        XCTAssertNil(offered(replying: true), "the box belongs to a reply")
        XCTAssertNil(offered(waitingOnReader: true), "a card waits on the reader")
        XCTAssertNil(offered(sendable: false), "the conversation cannot take a message")
        XCTAssertNil(offered(heldTurns: true), "a message sent waits for its turn (a full runner): the session still reads parked")
    }

    // MARK: - The account's switch

    func testTheSwitchIsOnUntilTurnedOff() throws {
        func prefs(_ json: String) throws -> UserPreferences {
            try JSONDecoder().decode(UserPreferences.self, from: Data(json.utf8))
        }
        XCTAssertTrue(try prefs("{}").suggestedReplies)
        XCTAssertTrue(try prefs(#"{"promptSuggestions":true}"#).suggestedReplies)
        XCTAssertFalse(try prefs(#"{"promptSuggestions":false}"#).suggestedReplies)
        XCTAssertTrue(try prefs(#"{"promptSuggestions":"no"}"#).suggestedReplies,
                      "a stray value reads as absent rather than failing the whole of `me`")
    }

    func testTurningItOffWritesOnlyThatKey() throws {
        let body = try JSONEncoder().encode(UpdatePreferencesRequest(promptSuggestions: false))
        let json = try XCTUnwrap(JSONSerialization.jsonObject(with: body) as? [String: Any])
        XCTAssertEqual(json.count, 1)
        XCTAssertEqual(json["promptSuggestions"] as? Bool, false)
    }

    // MARK: - The composer is wired to it

    private func composerSource() throws -> String {
        try repoSource("src/macos/OrbitApp/Sources/OrbitApp/Views/ComposerView.swift")
    }

    private func repoSource(_ path: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(path)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir = dir.deletingLastPathComponent()
        }
        // Deliberately a failure and not an `XCTSkip`: the touch clients' check reads the web and
        // Android sources, and one that opts out when they are gone is green on exactly that day.
        throw MissingFile(path: path)
    }

    private struct MissingFile: Error, CustomStringConvertible {
        let path: String
        var description: String {
            "\(path) was not found above this test file; if it moved, point this test at it rather than deleting the check"
        }
    }

    func testTheComposerOffersItFillsTheBoxAndSendsNothing() throws {
        let composer = try composerSource()
        XCTAssertTrue(composer.contains("ComposerLogic.offeredPromptSuggestion(\n            console.state.shownPromptSuggestion,"),
                      "the offer is the transcript's suggestion (translated where the server translated it, "
                          + "Settings › Translation), held to ComposerLogic's rule")
        XCTAssertTrue(composer.contains("PromptSuggestionLine(text: suggestion)"),
                      "the empty field draws it, on a Mac followed by the Tab key whether or not the box has the caret")
        XCTAssertTrue(composer.contains("if offeredSuggestion != nil { return \"\" }"),
                      "and gives it the placeholder's line")
        XCTAssertTrue(composer.contains("console.sending || console.awaitingReply"),
                      "a message on its way keeps the suggestion it answered out of the box it just left")
        XCTAssertTrue(composer.contains("heldTurns: !console.state.accepted.isEmpty || !console.state.queued.isEmpty"),
                      "and so does one sent and waiting in the tail, from this device or another")
        let accept = try XCTUnwrap(composer.range(of: "private func acceptSuggestion() {"))
        let body = String(composer[accept.upperBound...].prefix(240))
        XCTAssertTrue(body.contains("console.composerText = suggestion"), "Use fills the box")
        XCTAssertTrue(body.contains("requestFocus()"), "and focuses it")
        XCTAssertFalse(body.contains("send("), "Use never sends")
        XCTAssertTrue(composer.contains(".onKeyPress(keys: [.tab]) { press in"), "Tab takes it on the Mac")
    }

    /// A touch screen has no Use (design §4.1, §9 补充二): a double-tap on the field takes the guess,
    /// the field's own taps wait to see whether a second one follows (the keyboard a first tap raised
    /// would lift the field out from under the second), and "Double-tap" always follows the words.
    /// VoiceOver, whose double-tap is "activate", gets an action.
    func testATouchScreenTakesItWithADoubleTapOnTheField() throws {
        let composer = try composerSource()
        XCTAssertTrue(composer.contains("PromptSuggestionLine(text: suggestion)"),
                      "the iPhone line has no Use, and the hint stays")
        XCTAssertFalse(composer.contains("suggestionDoubleTapLearned"), "no learned flag: the hint stays")
        XCTAssertTrue(composer.contains("suggestion: offeredSuggestion, useSuggestion: useSuggestionByTouch, l10n: l10n)"),
                      "the field takes the double-tap only while a guess is on offer")

        let byTouch = try XCTUnwrap(composer.range(of: "private func useSuggestionByTouch() {"))
        let touchBody = String(composer[byTouch.upperBound...].prefix(220))
        XCTAssertTrue(touchBody.contains("PlatformHaptics.tap()"), "a light tap says it landed")
        XCTAssertTrue(touchBody.contains("acceptSuggestion()"), "the same fill as Use and Tab")
        XCTAssertFalse(touchBody.contains("send("), "a double-tap never sends")

        let editor = try XCTUnwrap(composer.range(of: "private struct GrowingTextEditor: UIViewRepresentable {"))
        let field = String(composer[editor.lowerBound...])
        XCTAssertTrue(field.contains("doubleTap.numberOfTapsRequired = 2"))
        XCTAssertTrue(field.contains("doubleTap.delaysTouchesEnded = false"), "touches reach the field as ever")
        XCTAssertTrue(field.contains("context.coordinator.doubleTap?.isEnabled = suggestion != nil"),
                      "no guess, no double-tap: the field's taps are its own, with no wait")
        XCTAssertTrue(field.contains("return other is UITapGestureRecognizer || NSStringFromClass(type(of: other)).contains(\"Tap\")"),
                      "with one, the field's taps wait on the double-tap, UIKit's multi-tap text gesture included")
        XCTAssertTrue(field.contains("shouldRecognizeSimultaneouslyWith other: UIGestureRecognizer) -> Bool {\n            gestureRecognizer === doubleTap"),
                      "and nothing of the field's that begins stops it")
        XCTAssertTrue(field.contains("UIAccessibilityCustomAction(\n            name: self.parent.l10n.t(OrbitL10n.Sessions.composerSuggestionUseAction))"),
                      "VoiceOver's way to take it")
        XCTAssertTrue(field.contains("view.accessibilityHint = suggestion.map {\n            l10n.t(OrbitL10n.Sessions.composerSuggestionReply, [\"text\": .text($0)])"))

        let line = try XCTUnwrap(composer.range(of: "private struct PromptSuggestionLine: View {"))
        let lineBody = String(composer[line.lowerBound...].prefix(3_000))
        XCTAssertTrue(lineBody.contains("Text(l10n.t(OrbitL10n.Sessions.composerSuggestionDoubleTap))"))
        XCTAssertTrue(lineBody.contains(".accessibilityHidden(true)"), "VoiceOver hears it from the field")
        XCTAssertTrue(lineBody.contains("Text(\"Tab\")"), "the Mac says Tab, as the web does")
        XCTAssertFalse(lineBody.contains("Button("), "no platform draws a button to take it")
        XCTAssertFalse(lineBody.contains("if tabTakesIt"), "the Mac's Tab key shows whether or not the box has the caret")
    }

    /// The guess takes the box's line (docs/mocks/prompt-suggestion-room, option B): the translation tag
    /// gives way while one is on offer, unless it is warning that translation is unavailable.
    func testASuggestionTakesTheTranslationTagsPlace() throws {
        let composer = try composerSource()
        let tag = try XCTUnwrap(composer.range(of: "private var showsTranslationTag: Bool {"))
        let body = String(composer[tag.upperBound...].prefix(400))
        XCTAssertTrue(body.contains("if offeredSuggestion == nil && !bare { return true }"), "no guess: the tag as before, except in Drive's bare composer")
        XCTAssertTrue(body.contains("SessionTranslation.temporarilyUnavailableUntil(app.user)"), "the warning still shows over a guess")
    }

    /// Every touch client says it the same way and offers the same action to a screen reader.
    func testTheTouchClientsShareTheHintAndTheAction() throws {
        let web = try repoSource("src/web/src/components/WorkspaceView.tsx")
        XCTAssertTrue(web.contains("aria-hidden=\"true\">\n            {t('sessions.composerSuggestionDoubleTap')}\n"), "the phone web's hint")
        XCTAssertTrue(web.contains("t('sessions.composerSuggestionUseNamed', { text: offeredSuggestion })"), "and its screen-reader button")
        let android = try repoSource("src/android/app/src/main/kotlin/io/orbitd/android/composer/SessionComposer.kt")
        XCTAssertTrue(android.contains("Text(LocalOrbitL10n.current.t(Sessions.composerSuggestionDoubleTap), Modifier"), "Android's hint")
        XCTAssertTrue(android.contains("CustomAccessibilityAction(l10n.t(Sessions.composerSuggestionUseAction))"), "and its TalkBack action")
    }
}
