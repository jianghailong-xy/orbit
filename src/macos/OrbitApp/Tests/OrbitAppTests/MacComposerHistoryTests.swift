import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

@MainActor
final class MacComposerHistoryTests: XCTestCase {
    private func makeWindow() -> NSWindow {
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 480, height: 320),
            styleMask: [.titled],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        return window
    }

    private func arrowEvent(
        keyCode: UInt16,
        modifiers: NSEvent.ModifierFlags,
        window: NSWindow
    ) throws -> NSEvent {
        let fullModifiers = modifiers.union([.numericPad, .function])
        let scalar: Int = keyCode == MacArrowKeyHandling.upArrowKeyCode
            ? NSUpArrowFunctionKey
            : NSDownArrowFunctionKey
        let chars = String(UnicodeScalar(scalar)!)
        return try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown,
            location: .zero,
            modifierFlags: fullModifiers,
            timestamp: 0,
            windowNumber: window.windowNumber,
            context: nil,
            characters: chars,
            charactersIgnoringModifiers: chars,
            isARepeat: false,
            keyCode: keyCode
        ))
    }

    func testArrowUpAndDownRecallHistoryAndParkCaretInTextView() throws {
        let window = makeWindow()
        let textView = NSTextView(frame: NSRect(x: 0, y: 0, width: 320, height: 80))
        textView.isEditable = true
        textView.string = ""
        window.contentView?.addSubview(textView)
        XCTAssertTrue(window.makeFirstResponder(textView))

        var nav = ComposerHistoryNavigator()
        let history = ["First message", "Second line 1\nSecond line 2"]
        let up = try arrowEvent(keyCode: MacArrowKeyHandling.upArrowKeyCode, modifiers: [], window: window)
        let down = try arrowEvent(keyCode: MacArrowKeyHandling.downArrowKeyCode, modifiers: [], window: window)

        let step: (StepDirection, EditableTextCaret) -> ComposerHistoryNavigator.StepResult? = { dir, caret in
            guard let result = nav.step(dir, currentText: textView.string, caret: caret, history: history) else {
                return nil
            }
            // Simulate SwiftUI updating the field editor (AppKit leaves caret at end on string change).
            textView.string = result.text
            textView.setSelectedRange(NSRange(location: (result.text as NSString).length, length: 0))
            return result
        }
        let placeCaret: (NSTextView, ComposerHistoryNavigator.StepResult) -> Void = { tv, result in
            let location = result.caretPosition == .start ? 0 : (tv.string as NSString).length
            tv.setSelectedRange(NSRange(location: location, length: 0))
        }

        // First Up recalls newest multi-line entry and parks caret at 0.
        XCTAssertTrue(MacComposerHistoryKeyHandling.handleArrow(
            up, in: window, isFocused: { true }, isSuppressed: { false }, onStep: step, placeCaret: placeCaret
        ))
        XCTAssertEqual(textView.string, "Second line 1\nSecond line 2")
        XCTAssertEqual(textView.selectedRange(), NSRange(location: 0, length: 0))

        // Second Up steps to older entry because caret was parked on line 1.
        XCTAssertTrue(MacComposerHistoryKeyHandling.handleArrow(
            up, in: window, isFocused: { true }, isSuppressed: { false }, onStep: step, placeCaret: placeCaret
        ))
        XCTAssertEqual(textView.string, "First message")
        XCTAssertEqual(textView.selectedRange(), NSRange(location: 0, length: 0))

        // Down steps forward and parks caret at end so another Down restores the draft.
        XCTAssertTrue(MacComposerHistoryKeyHandling.handleArrow(
            down, in: window, isFocused: { true }, isSuppressed: { false }, onStep: step, placeCaret: placeCaret
        ))
        XCTAssertEqual(textView.string, "Second line 1\nSecond line 2")
        XCTAssertEqual(textView.selectedRange(), NSRange(location: (textView.string as NSString).length, length: 0))

        XCTAssertTrue(MacComposerHistoryKeyHandling.handleArrow(
            down, in: window, isFocused: { true }, isSuppressed: { false }, onStep: step, placeCaret: placeCaret
        ))
        XCTAssertEqual(textView.string, "")
        XCTAssertEqual(textView.selectedRange(), NSRange(location: 0, length: 0))
    }

    func testModifiersSelectionIMEFocusSuppressionAndOverlaysDeferArrow() throws {
        let window = makeWindow()
        let otherWindow = makeWindow()
        let textView = NSTextView(frame: NSRect(x: 0, y: 0, width: 320, height: 80))
        textView.isEditable = true
        textView.string = "line 1\nline 2"
        window.contentView?.addSubview(textView)
        XCTAssertTrue(window.makeFirstResponder(textView))

        var nav = ComposerHistoryNavigator()
        let history = ["previous"]
        let step: (StepDirection, EditableTextCaret) -> ComposerHistoryNavigator.StepResult? = { dir, caret in
            nav.step(dir, currentText: textView.string, caret: caret, history: history)
        }

        let up = try arrowEvent(keyCode: MacArrowKeyHandling.upArrowKeyCode, modifiers: [], window: window)
        let cmdUp = try arrowEvent(keyCode: MacArrowKeyHandling.upArrowKeyCode, modifiers: .command, window: window)
        let shiftUp = try arrowEvent(keyCode: MacArrowKeyHandling.upArrowKeyCode, modifiers: .shift, window: window)
        let optUp = try arrowEvent(keyCode: MacArrowKeyHandling.upArrowKeyCode, modifiers: .option, window: window)
        let otherUp = try arrowEvent(keyCode: MacArrowKeyHandling.upArrowKeyCode, modifiers: [], window: otherWindow)

        // Caret on line 2 defers Up to normal cursor movement.
        textView.setSelectedRange(NSRange(location: (textView.string as NSString).length, length: 0))
        XCTAssertFalse(MacComposerHistoryKeyHandling.handleArrow(
            up, in: window, isFocused: { true }, isSuppressed: { false }, onStep: step
        ))

        // Caret on line 1, but modifier keys / other window / unfocused / suppressed / eventTracking all defer.
        textView.setSelectedRange(NSRange(location: 0, length: 0))
        XCTAssertFalse(MacComposerHistoryKeyHandling.handleArrow(cmdUp, in: window, isFocused: { true }, isSuppressed: { false }, onStep: step))
        XCTAssertFalse(MacComposerHistoryKeyHandling.handleArrow(shiftUp, in: window, isFocused: { true }, isSuppressed: { false }, onStep: step))
        XCTAssertFalse(MacComposerHistoryKeyHandling.handleArrow(optUp, in: window, isFocused: { true }, isSuppressed: { false }, onStep: step))
        XCTAssertFalse(MacComposerHistoryKeyHandling.handleArrow(otherUp, in: window, isFocused: { true }, isSuppressed: { false }, onStep: step))
        XCTAssertFalse(MacComposerHistoryKeyHandling.handleArrow(up, in: window, isFocused: { false }, isSuppressed: { false }, onStep: step))
        XCTAssertFalse(MacComposerHistoryKeyHandling.handleArrow(up, in: window, isFocused: { true }, isSuppressed: { true }, onStep: step))
        XCTAssertFalse(MacComposerHistoryKeyHandling.handleArrow(
            up, in: window, runLoopMode: .eventTracking, isFocused: { true }, isSuppressed: { false }, onStep: step
        ))

        // Selection defers.
        textView.setSelectedRange(NSRange(location: 0, length: 4))
        XCTAssertFalse(MacComposerHistoryKeyHandling.handleArrow(up, in: window, isFocused: { true }, isSuppressed: { false }, onStep: step))

        // IME marked text defers.
        textView.setSelectedRange(NSRange(location: 0, length: 0))
        textView.setMarkedText("ni", selectedRange: NSRange(location: 2, length: 0), replacementRange: NSRange(location: 0, length: 0))
        XCTAssertTrue(textView.hasMarkedText())
        XCTAssertFalse(MacComposerHistoryKeyHandling.handleArrow(up, in: window, isFocused: { true }, isSuppressed: { false }, onStep: step))
        textView.unmarkText()

        // Visible interactive NSPanel (e.g. OrbitMenu) defers; hover tooltip panel does not.
        let menuPanel = NSPanel(
            contentRect: NSRect(x: 0, y: 0, width: 120, height: 120),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        menuPanel.isReleasedWhenClosed = false
        menuPanel.ignoresMouseEvents = false
        window.addChildWindow(menuPanel, ordered: .above)
        menuPanel.orderFront(nil)
        XCTAssertFalse(MacComposerHistoryKeyHandling.handleArrow(up, in: window, isFocused: { true }, isSuppressed: { false }, onStep: step))
        menuPanel.ignoresMouseEvents = true
        XCTAssertTrue(MacComposerHistoryKeyHandling.handleArrow(up, in: window, isFocused: { true }, isSuppressed: { false }, onStep: step))
        window.removeChildWindow(menuPanel)
        menuPanel.orderOut(nil)
    }

    func testConsoleModelStepsStoredAndTranscriptHistoryAndResetsOnEdit() throws {
        let suite = "orbit.tests.consoleHistory.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        defer { defaults.removePersistentDomain(forName: suite) }

        var reducer = TranscriptReducer()
        let page = try JSONDecoder().decode(EventPage.self, from: Data(#"""
        {"events":[{"seq":1,"type":"user","turnId":"t1","payload":{"text":"Sent on web"}},
                   {"seq":2,"type":"assistant","turnId":"t1","payload":{"text":"done"}},
                   {"seq":3,"type":"turn_end","turnId":"t1","payload":{"subtype":"success"}}],"hasMore":false}
        """#.utf8))
        reducer.applyTailPage(page)

        let baseURL = URL(string: "https://orbit.test")!
        let tokens = InMemoryTokenStore()
        let console = ConsoleModel(
            sessionID: "sess-history-1",
            baseURL: baseURL,
            tokenStore: tokens,
            attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens),
            restoring: reducer
        )
        console.composerHistoryStore = ComposerHistoryStore(defaults: defaults)

        // Even before sending anything on macOS, Up recalls the existing transcript prompt.
        let emptyCaret = EditableTextCaret(textLength: 0, selectionLocation: 0, selectionLength: 0)
        XCTAssertEqual(
            console.stepComposerHistory(.previous, caret: emptyCaret),
            .init(text: "Sent on web", caretPosition: .start)
        )
        XCTAssertEqual(console.composerText, "Sent on web")
        console.composerText = ""
        console.resetComposerHistoryNavigation()

        // Recording a local shell send merges cleanly after the transcript entry.
        console.composerHistoryStore.push(sessionID: "sess-history-1", entry: "Sent on web")
        console.composerHistoryStore.push(sessionID: "sess-history-1", text: "ls", shell: true)

        XCTAssertEqual(
            console.stepComposerHistory(.previous, caret: emptyCaret),
            .init(text: "!ls", caretPosition: .start)
        )
        XCTAssertEqual(console.composerText, "!ls")

        XCTAssertEqual(
            console.stepComposerHistory(.previous, caret: EditableTextCaret(textLength: 3, selectionLocation: 0, selectionLength: 0)),
            .init(text: "Sent on web", caretPosition: .start)
        )
        XCTAssertEqual(console.composerText, "Sent on web")

        // Editing text exits history recall.
        console.composerText = "Sent on web edited"
        console.noteComposerTextChanged(console.composerText)
        XCTAssertNil(console.stepComposerHistory(.next, caret: EditableTextCaret(textLength: 18, selectionLocation: 18, selectionLength: 0)))

        // Next Up stashes edited draft and starts from newest again.
        XCTAssertEqual(
            console.stepComposerHistory(.previous, caret: EditableTextCaret(textLength: 18, selectionLocation: 18, selectionLength: 0)),
            .init(text: "!ls", caretPosition: .start)
        )
        XCTAssertEqual(
            console.stepComposerHistory(.next, caret: EditableTextCaret(textLength: 3, selectionLocation: 3, selectionLength: 0)),
            .init(text: "Sent on web edited", caretPosition: .end)
        )
        XCTAssertEqual(console.composerText, "Sent on web edited")
    }

    private func firstTextField(in view: NSView) -> NSTextField? {
        if let field = view as? NSTextField, field.isEditable { return field }
        for sub in view.subviews {
            if let found = firstTextField(in: sub) { return found }
        }
        return nil
    }

    private func pumpRunLoop(_ seconds: TimeInterval = 0.12) {
        RunLoop.current.run(until: Date().addingTimeInterval(seconds))
    }

    func testLiveSwiftUIComposerViewRecallsHistoryAndParksCaretOnArrowKeys() throws {
        _ = NSApplication.shared
        NSApp.setActivationPolicy(.regular)

        let suite = "orbit.tests.liveComposerHistory.\(UUID().uuidString)"
        let defaults = UserDefaults(suiteName: suite)!
        defaults.removePersistentDomain(forName: suite)
        defer { defaults.removePersistentDomain(forName: suite) }

        var reducer = TranscriptReducer()
        let page = try JSONDecoder().decode(EventPage.self, from: Data(#"""
        {"events":[
          {"seq":1,"type":"user","turnId":"t1","payload":{"text":"First message"}},
          {"seq":2,"type":"assistant","turnId":"t1","payload":{"text":"ok"}},
          {"seq":3,"type":"user","turnId":"t2","payload":{"text":"Second line 1\nSecond line 2"}},
          {"seq":4,"type":"assistant","turnId":"t2","payload":{"text":"done"}},
          {"seq":5,"type":"turn_end","turnId":"t2","payload":{"subtype":"success"}}
        ],"hasMore":false}
        """#.utf8))
        reducer.applyTailPage(page)

        let baseURL = URL(string: "https://orbit.test")!
        let tokens = InMemoryTokenStore()
        let console = ConsoleModel(
            sessionID: "sess-live-history",
            baseURL: baseURL,
            tokenStore: tokens,
            attachments: AttachmentImageStore(baseURL: baseURL, tokenStore: tokens),
            restoring: reducer
        )
        console.composerHistoryStore = ComposerHistoryStore(defaults: defaults)
        let app = AppModel()

        let host = NSHostingView(
            rootView: ComposerView(console: console, autoFocus: true)
                .frame(width: 600)
                .environment(app)
        )
        host.frame = NSRect(x: 0, y: 0, width: 600, height: 180)
        let window = NSWindow(
            contentRect: host.frame,
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        window.contentView = host
        window.makeKeyAndOrderFront(nil)
        NSApp.activate(ignoringOtherApps: true)
        defer {
            window.contentView = nil
            window.orderOut(nil)
        }

        host.layoutSubtreeIfNeeded()
        pumpRunLoop(0.25)

        if !(window.firstResponder is NSTextView), let field = firstTextField(in: host) {
            window.makeFirstResponder(field)
            pumpRunLoop(0.15)
        }

        let textView = try XCTUnwrap(
            window.firstResponder as? NSTextView,
            "Expected live ComposerView TextField to focus an editable NSTextView; firstResponder=\(String(describing: window.firstResponder))"
        )
        XCTAssertTrue(textView.isEditable)

        let up = try arrowEvent(keyCode: MacArrowKeyHandling.upArrowKeyCode, modifiers: [], window: window)
        let down = try arrowEvent(keyCode: MacArrowKeyHandling.downArrowKeyCode, modifiers: [], window: window)

        // 1. First Up recalls the newest multi-line message and parks caret at start (0).
        NSApp.sendEvent(up)
        pumpRunLoop(0.15)
        XCTAssertEqual(console.composerText, "Second line 1\nSecond line 2")
        XCTAssertEqual(textView.string, "Second line 1\nSecond line 2")
        XCTAssertEqual(textView.selectedRange(), NSRange(location: 0, length: 0))

        // 2. Second Up steps to the older message because caret was parked at 0 (line 1).
        NSApp.sendEvent(up)
        pumpRunLoop(0.15)
        XCTAssertEqual(console.composerText, "First message")
        XCTAssertEqual(textView.string, "First message")
        XCTAssertEqual(textView.selectedRange(), NSRange(location: 0, length: 0))

        // 3. Down steps forward to the multi-line message and parks caret at end.
        NSApp.sendEvent(down)
        pumpRunLoop(0.15)
        XCTAssertEqual(console.composerText, "Second line 1\nSecond line 2")
        XCTAssertEqual(textView.string, "Second line 1\nSecond line 2")
        XCTAssertEqual(
            textView.selectedRange(),
            NSRange(location: ("Second line 1\nSecond line 2" as NSString).length, length: 0)
        )

        // 4. Down again restores the empty draft.
        NSApp.sendEvent(down)
        pumpRunLoop(0.15)
        XCTAssertEqual(console.composerText, "")
        XCTAssertEqual(textView.string, "")
        XCTAssertEqual(textView.selectedRange(), NSRange(location: 0, length: 0))

        // 5. Multi-line draft: Up from line 2 passes through to NSTextView (moves caret up, keeps draft).
        let draft = "Draft line 1\nDraft line 2"
        console.composerText = draft
        pumpRunLoop(0.15)
        XCTAssertEqual(textView.string, draft)
        textView.setSelectedRange(NSRange(location: (draft as NSString).length, length: 0))

        NSApp.sendEvent(up)
        pumpRunLoop(0.15)
        XCTAssertEqual(console.composerText, draft, "Up on line 2 must not hijack cursor navigation")
        XCTAssertLessThan(
            textView.selectedRange().location,
            ("Draft line 1\n" as NSString).length,
            "NSTextView should have moved caret onto line 1"
        )

        // 6. Up again from line 1 recalls newest history and stashes the multi-line draft.
        NSApp.sendEvent(up)
        pumpRunLoop(0.15)
        XCTAssertEqual(console.composerText, "Second line 1\nSecond line 2")
        XCTAssertEqual(textView.selectedRange(), NSRange(location: 0, length: 0))

        // 7. Down from line 1 of recalled multi-line entry moves caret to line 2 instead of exiting.
        NSApp.sendEvent(down)
        pumpRunLoop(0.15)
        XCTAssertEqual(console.composerText, "Second line 1\nSecond line 2")
        XCTAssertGreaterThanOrEqual(
            textView.selectedRange().location,
            ("Second line 1\n" as NSString).length,
            "Down on line 1 should move caret to line 2"
        )

        // 8. Down from line 2 restores the stashed multi-line draft and parks caret at end.
        NSApp.sendEvent(down)
        pumpRunLoop(0.15)
        XCTAssertEqual(console.composerText, draft)
        XCTAssertEqual(textView.string, draft)
        XCTAssertEqual(textView.selectedRange(), NSRange(location: (draft as NSString).length, length: 0))
    }
}
