import AppKit
import XCTest
import OrbitKit
@testable import OrbitApp

@MainActor
final class MacArrowKeyNavigationTests: XCTestCase {
    private final class FocusableTableView: NSTableView {
        override var acceptsFirstResponder: Bool { true }
    }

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
        // AppKit always includes .numericPad and .function on hardware arrow key events.
        let fullModifiers = modifiers.union([.numericPad, .function])
        return try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown,
            location: .zero,
            modifierFlags: fullModifiers,
            timestamp: 0,
            windowNumber: window.windowNumber,
            context: nil,
            characters: "",
            charactersIgnoringModifiers: "",
            isARepeat: false,
            keyCode: keyCode
        ))
    }

    func testWorkspaceArrowHandlesCmdUpAndCmdDownAndMasksArrowFlags() throws {
        let window = makeWindow()
        var stepped: [StepDirection] = []

        let down = try arrowEvent(keyCode: MacArrowKeyHandling.downArrowKeyCode, modifiers: .command, window: window)
        XCTAssertTrue(MacArrowKeyHandling.handleWorkspaceArrow(down, in: window, isEnabled: { true }) {
            stepped.append($0)
            return true
        })

        let up = try arrowEvent(keyCode: MacArrowKeyHandling.upArrowKeyCode, modifiers: .command, window: window)
        XCTAssertTrue(MacArrowKeyHandling.handleWorkspaceArrow(up, in: window, isEnabled: { true }) {
            stepped.append($0)
            return true
        })

        // Bare arrows and extra modifiers are ignored by workspace step.
        let bareDown = try arrowEvent(keyCode: MacArrowKeyHandling.downArrowKeyCode, modifiers: [], window: window)
        XCTAssertFalse(MacArrowKeyHandling.handleWorkspaceArrow(bareDown, in: window, isEnabled: { true }) {
            stepped.append($0)
            return true
        })

        let shiftCmdDown = try arrowEvent(keyCode: MacArrowKeyHandling.downArrowKeyCode, modifiers: [.command, .shift], window: window)
        XCTAssertFalse(MacArrowKeyHandling.handleWorkspaceArrow(shiftCmdDown, in: window, isEnabled: { true }) {
            stepped.append($0)
            return true
        })

        XCTAssertEqual(stepped, [.next, .previous])
    }

    func testWorkspaceArrowRespectsEditableTextCaretEdges() throws {
        let window = makeWindow()
        let textView = NSTextView(frame: NSRect(x: 0, y: 0, width: 200, height: 80))
        textView.isEditable = true
        textView.string = "hello world"
        window.contentView?.addSubview(textView)
        window.makeFirstResponder(textView)

        var stepped: [StepDirection] = []
        let down = try arrowEvent(keyCode: MacArrowKeyHandling.downArrowKeyCode, modifiers: .command, window: window)
        let up = try arrowEvent(keyCode: MacArrowKeyHandling.upArrowKeyCode, modifiers: .command, window: window)

        // Middle of text: text view keeps both ⌘↑ and ⌘↓.
        textView.setSelectedRange(NSRange(location: 5, length: 0))
        XCTAssertFalse(MacArrowKeyHandling.handleWorkspaceArrow(down, in: window, isEnabled: { true }) { stepped.append($0); return true })
        XCTAssertFalse(MacArrowKeyHandling.handleWorkspaceArrow(up, in: window, isEnabled: { true }) { stepped.append($0); return true })

        // End of text: ⌘↓ steps workspace, ⌘↑ moves caret to start.
        textView.setSelectedRange(NSRange(location: 11, length: 0))
        XCTAssertFalse(MacArrowKeyHandling.handleWorkspaceArrow(up, in: window, isEnabled: { true }) { stepped.append($0); return true })
        XCTAssertTrue(MacArrowKeyHandling.handleWorkspaceArrow(down, in: window, isEnabled: { true }) { stepped.append($0); return true })

        // Start of text: ⌘↑ steps workspace, ⌘↓ moves caret to end.
        textView.setSelectedRange(NSRange(location: 0, length: 0))
        XCTAssertFalse(MacArrowKeyHandling.handleWorkspaceArrow(down, in: window, isEnabled: { true }) { stepped.append($0); return true })
        XCTAssertTrue(MacArrowKeyHandling.handleWorkspaceArrow(up, in: window, isEnabled: { true }) { stepped.append($0); return true })

        // Empty text view: both ⌘↑ and ⌘↓ step workspace.
        textView.string = ""
        textView.setSelectedRange(NSRange(location: 0, length: 0))
        XCTAssertTrue(MacArrowKeyHandling.handleWorkspaceArrow(up, in: window, isEnabled: { true }) { stepped.append($0); return true })
        XCTAssertTrue(MacArrowKeyHandling.handleWorkspaceArrow(down, in: window, isEnabled: { true }) { stepped.append($0); return true })

        XCTAssertEqual(stepped, [.next, .previous, .previous, .next])
    }

    func testSessionListArrowHandlesBareArrowsAndDefersToEditableTextAndSelectableTables() throws {
        let window = makeWindow()
        let ownTable = FocusableTableView(frame: NSRect(x: 0, y: 0, width: 200, height: 200))
        ownTable.identifier = MacArrowKeyHandling.selectableListTableIdentifier
        let transcriptTable = FocusableTableView(frame: NSRect(x: 200, y: 0, width: 200, height: 200))
        let projectTable = FocusableTableView(frame: NSRect(x: 400, y: 0, width: 200, height: 200))
        projectTable.identifier = MacArrowKeyHandling.selectableListTableIdentifier
        let editable = NSTextView(frame: NSRect(x: 0, y: 0, width: 200, height: 60))
        editable.isEditable = true
        let readOnly = NSTextView(frame: NSRect(x: 0, y: 0, width: 200, height: 60))
        readOnly.isEditable = false

        window.contentView?.addSubview(ownTable)
        window.contentView?.addSubview(transcriptTable)
        window.contentView?.addSubview(projectTable)
        window.contentView?.addSubview(editable)
        window.contentView?.addSubview(readOnly)

        let down = try arrowEvent(keyCode: MacArrowKeyHandling.downArrowKeyCode, modifiers: [], window: window)
        let up = try arrowEvent(keyCode: MacArrowKeyHandling.upArrowKeyCode, modifiers: [], window: window)
        let shiftDown = try arrowEvent(keyCode: MacArrowKeyHandling.downArrowKeyCode, modifiers: .shift, window: window)
        let cmdDown = try arrowEvent(keyCode: MacArrowKeyHandling.downArrowKeyCode, modifiers: .command, window: window)

        var stepped: [StepDirection] = []

        // Own table focused: bare ↑/↓ handled; Shift+↓ and ⌘↓ ignored.
        XCTAssertTrue(window.makeFirstResponder(ownTable))
        XCTAssertTrue(MacArrowKeyHandling.handleSessionListArrow(down, in: window, ownTableView: ownTable, isEnabled: { true }) { stepped.append($0); return true })
        XCTAssertFalse(MacArrowKeyHandling.handleSessionListArrow(shiftDown, in: window, ownTableView: ownTable, isEnabled: { true }) { stepped.append($0); return true })
        XCTAssertFalse(MacArrowKeyHandling.handleSessionListArrow(cmdDown, in: window, ownTableView: ownTable, isEnabled: { true }) { stepped.append($0); return true })

        // Clicking the chat transcript's non-selectable List (NSTableView) still steps the session list.
        XCTAssertTrue(window.makeFirstResponder(transcriptTable))
        XCTAssertTrue(MacArrowKeyHandling.handleSessionListArrow(down, in: window, ownTableView: ownTable, isEnabled: { true }) { stepped.append($0); return true })

        // Read-only transcript text focused: bare ↑/↓ still steps session list.
        XCTAssertTrue(window.makeFirstResponder(readOnly))
        XCTAssertTrue(MacArrowKeyHandling.handleSessionListArrow(up, in: window, ownTableView: ownTable, isEnabled: { true }) { stepped.append($0); return true })

        // Editable composer focused: deferred so typing/caret/slash menu keeps arrows.
        XCTAssertTrue(window.makeFirstResponder(editable))
        XCTAssertFalse(MacArrowKeyHandling.handleSessionListArrow(down, in: window, ownTableView: ownTable, isEnabled: { true }) { stepped.append($0); return true })

        // Another selectable list table (e.g. right-hand project sessions column) focused: deferred.
        XCTAssertTrue(window.makeFirstResponder(projectTable))
        XCTAssertFalse(MacArrowKeyHandling.handleSessionListArrow(down, in: window, ownTableView: ownTable, isEnabled: { true }) { stepped.append($0); return true })

        XCTAssertEqual(stepped, [.next, .next, .previous])
    }

    func testOtherWindowEventsAreIgnored() throws {
        let mainWindow = makeWindow()
        let otherWindow = makeWindow()
        let down = try arrowEvent(keyCode: MacArrowKeyHandling.downArrowKeyCode, modifiers: .command, window: otherWindow)
        let bareDown = try arrowEvent(keyCode: MacArrowKeyHandling.downArrowKeyCode, modifiers: [], window: otherWindow)

        XCTAssertFalse(MacArrowKeyHandling.handleWorkspaceArrow(down, in: mainWindow, isEnabled: { true }) { _ in true })
        XCTAssertFalse(MacArrowKeyHandling.handleSessionListArrow(bareDown, in: mainWindow, ownTableView: nil, isEnabled: { true }) { _ in true })
    }
}
