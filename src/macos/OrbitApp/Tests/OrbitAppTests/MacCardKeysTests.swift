import AppKit
import XCTest
@testable import OrbitApp

/// Which card Return answers on the Mac (`MacCardKeys`), by the browser's rules (`CardHotkey.ts`).
@MainActor
final class MacCardKeysTests: XCTestCase {
    private var window: NSWindow!
    private var pressed: [String] = []
    private let keys = MacCardKeys.shared

    override func setUp() async throws {
        _ = NSApplication.shared
        window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 480, height: 320),
                          styleMask: [.titled], backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        pressed = []
    }

    override func tearDown() async throws {
        window.contentView = nil
        window = nil
    }

    /// A button `y` points above the window's bottom edge: a greater `y` is higher on the screen.
    @discardableResult
    private func button(_ name: String, y: CGFloat, chord: Bool = false, card: String? = nil) -> MacCardKeyClaimView {
        let view = MacCardKeyClaimView(frame: NSRect(x: 0, y: y, width: 80, height: 20))
        view.chord = chord
        view.card = card
        view.press = { [weak self] in self?.pressed.append(name) }
        window.contentView?.addSubview(view)
        keys.refreshNow()
        return view
    }

    private func type(_ modifiers: NSEvent.ModifierFlags = [], keyCode: UInt16 = 36, isARepeat: Bool = false) throws -> Bool {
        keys.handle(try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: modifiers, timestamp: 0,
            windowNumber: window.windowNumber, context: nil, characters: "\r",
            charactersIgnoringModifiers: "\r", isARepeat: isARepeat, keyCode: keyCode)), runLoopMode: .default)
    }

    func testReturnAnswersTheHighestCardAndPassesDownOnceItIsAnswered() throws {
        let lower = button("lower", y: 20)
        let upper = button("upper", y: 200)
        XCTAssertTrue(upper.held)
        XCTAssertFalse(lower.held, "only the card that holds the key shows its mark")
        XCTAssertTrue(try type())
        upper.asking = false
        keys.refreshNow()
        XCTAssertTrue(lower.held)
        XCTAssertFalse(try type(isARepeat: true), "a held key does not answer the next card")
        XCTAssertTrue(try type())
        XCTAssertEqual(pressed, ["upper", "lower"])
    }

    func testTheChordIsTheTopCardsOwnOrNobodys() throws {
        button("merge", y: 20, chord: true)
        button("approve", y: 200, card: "a")
        XCTAssertFalse(try type(.command), "a card below does not take the chord the top card has no use for")
        let always = button("always", y: 200, chord: true, card: "a")
        XCTAssertTrue(always.held)
        XCTAssertTrue(try type(.command))
        XCTAssertTrue(try type())
        XCTAssertEqual(pressed, ["always", "approve"])
        XCTAssertFalse(try type(.shift))
        XCTAssertFalse(try type(.option))
        XCTAssertFalse(try type(keyCode: 49))
    }

    func testWordsInAFieldKeepTheKeys() throws {
        button("approve", y: 200)
        let field = NSTextView(frame: NSRect(x: 0, y: 0, width: 200, height: 20))
        window.contentView?.addSubview(field)
        XCTAssertTrue(window.makeFirstResponder(field))
        field.string = "hello"
        XCTAssertFalse(try type())
        XCTAssertFalse(try type(.command))
        field.string = ""
        let composer = MacCardKeyComposerGuard.GuardView()
        composer.holds = true
        window.contentView?.addSubview(composer)
        XCTAssertFalse(try type(), "a reply or a file under way sends on Return")
        composer.holds = false
        XCTAssertTrue(try type())
        XCTAssertEqual(pressed, ["approve"])
    }

    func testAPressWaitsForTheMark() throws {
        button("approve", y: 200)
        button("newer", y: 260)
        XCTAssertTrue(try type())
        XCTAssertEqual(pressed, ["newer"])
        let late = MacCardKeyClaimView(frame: NSRect(x: 0, y: 290, width: 80, height: 20))
        late.press = { [weak self] in self?.pressed.append("late") }
        window.contentView?.addSubview(late)
        XCTAssertFalse(try type(), "a card whose mark is not drawn yet is not answered")
        XCTAssertEqual(pressed, ["newer"])
    }
}
