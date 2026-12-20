import AppKit
import XCTest
import OrbitKit
@testable import OrbitApp

@MainActor
final class MacSettingsEscapeTests: XCTestCase {
    private final class StubPanel: NSPanel {
        var visibleOverride = true
        override var isVisible: Bool { visibleOverride }
    }

    private final class FlippedView: NSView {
        override var isFlipped: Bool { true }
    }

    private final class NonFlippedView: NSView {
        override var isFlipped: Bool { false }
    }

    private func makeWindow() -> NSWindow {
        _ = NSApplication.shared
        let window = NSWindow(
            contentRect: NSRect(x: 0, y: 0, width: 480, height: 320),
            styleMask: [.titled, .closable],
            backing: .buffered,
            defer: false
        )
        window.isReleasedWhenClosed = false
        return window
    }

    private func keyEvent(
        keyCode: UInt16 = MacEscapeKeyHandling.escapeKeyCode,
        modifiers: NSEvent.ModifierFlags = [],
        isARepeat: Bool = false,
        window: NSWindow
    ) throws -> NSEvent {
        try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown,
            location: .zero,
            modifierFlags: modifiers,
            timestamp: 0,
            windowNumber: window.windowNumber,
            context: nil,
            characters: "\u{1B}",
            charactersIgnoringModifiers: "\u{1B}",
            isARepeat: isARepeat,
            keyCode: keyCode
        ))
    }

    func testBareEscapeTriggersAndRejectsModifiersRepeatsOtherKeysAndOtherWindows() throws {
        let window = makeWindow()
        let otherWindow = makeWindow()
        var count = 0

        let bare = try keyEvent(window: window)
        XCTAssertTrue(MacEscapeKeyHandling.handleEscape(bare, in: window, isEnabled: { true }) { _ in
            count += 1
            return true
        })

        // Modifier combinations, repeats, other keys, other windows, and disabled state do not trigger.
        for mods: NSEvent.ModifierFlags in [.command, .shift, .option, .control] {
            let modified = try keyEvent(modifiers: mods, window: window)
            XCTAssertFalse(MacEscapeKeyHandling.handleEscape(modified, in: window, isEnabled: { true }) { _ in
                count += 1
                return true
            })
        }

        let repeated = try keyEvent(isARepeat: true, window: window)
        XCTAssertFalse(MacEscapeKeyHandling.handleEscape(repeated, in: window, isEnabled: { true }) { _ in
            count += 1
            return true
        })

        let otherKey = try keyEvent(keyCode: 36, window: window)
        XCTAssertFalse(MacEscapeKeyHandling.handleEscape(otherKey, in: window, isEnabled: { true }) { _ in
            count += 1
            return true
        })

        let otherWindowEscape = try keyEvent(window: otherWindow)
        XCTAssertFalse(MacEscapeKeyHandling.handleEscape(otherWindowEscape, in: window, isEnabled: { true }) { _ in
            count += 1
            return true
        })

        XCTAssertFalse(MacEscapeKeyHandling.handleEscape(bare, in: window, isEnabled: { false }) { _ in
            count += 1
            return true
        })

        XCTAssertEqual(count, 1)
    }

    func testEscapeDefersToInteractivePanelsAndEventTrackingButNotHoverTooltips() throws {
        let window = makeWindow()
        let esc = try keyEvent(window: window)

        // Open native menu / pop-up tracking loop owns Escape.
        XCTAssertFalse(MacEscapeKeyHandling.handleEscape(
            esc, in: window, runLoopMode: .eventTracking, isEnabled: { true }
        ) { _ in true })

        // Visible interactive child panel (e.g. OrbitMenu or popover) owns Escape.
        let menuPanel = StubPanel(
            contentRect: NSRect(x: 0, y: 0, width: 180, height: 120),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        menuPanel.isReleasedWhenClosed = false
        menuPanel.ignoresMouseEvents = false
        menuPanel.visibleOverride = true
        window.addChildWindow(menuPanel, ordered: .above)
        defer { window.removeChildWindow(menuPanel) }

        XCTAssertFalse(MacEscapeKeyHandling.handleEscape(esc, in: window, isEnabled: { true }) { _ in true })

        // Hidden panel does not block Escape.
        menuPanel.visibleOverride = false
        XCTAssertTrue(MacEscapeKeyHandling.handleEscape(esc, in: window, isEnabled: { true }) { _ in true })

        // Hover tooltip panel (`ignoresMouseEvents == true`) does not block Escape.
        let tooltipPanel = StubPanel(
            contentRect: NSRect(x: 0, y: 0, width: 120, height: 32),
            styleMask: [.borderless, .nonactivatingPanel],
            backing: .buffered,
            defer: false
        )
        tooltipPanel.isReleasedWhenClosed = false
        tooltipPanel.ignoresMouseEvents = true
        tooltipPanel.visibleOverride = true
        window.addChildWindow(tooltipPanel, ordered: .above)
        defer { window.removeChildWindow(tooltipPanel) }

        XCTAssertTrue(MacEscapeKeyHandling.handleEscape(esc, in: window, isEnabled: { true }) { _ in true })
    }

    func testEscapeDefersDuringIMECompositionOnly() throws {
        let window = makeWindow()
        let textView = NSTextView(frame: NSRect(x: 0, y: 0, width: 200, height: 40))
        textView.isEditable = true
        textView.string = "theme"
        window.contentView?.addSubview(textView)
        XCTAssertTrue(window.makeFirstResponder(textView))

        let esc = try keyEvent(window: window)

        // Plain focused text field without marked IME text still responds to Escape.
        XCTAssertFalse(textView.hasMarkedText())
        XCTAssertTrue(MacEscapeKeyHandling.handleEscape(esc, in: window, isEnabled: { true }) { _ in true })

        // Active IME composition owns Escape to cancel the candidate window first.
        textView.setMarkedText("ni", selectedRange: NSRange(location: 2, length: 0), replacementRange: NSRange(location: NSNotFound, length: 0))
        XCTAssertTrue(textView.hasMarkedText())
        XCTAssertFalse(MacEscapeKeyHandling.handleEscape(esc, in: window, isEnabled: { true }) { _ in true })

        textView.unmarkText()
        XCTAssertFalse(textView.hasMarkedText())
        XCTAssertTrue(MacEscapeKeyHandling.handleEscape(esc, in: window, isEnabled: { true }) { _ in true })
    }

    func testSettingsNavEscapeClearsVisibleSearchThenReturnsToBackSection() {
        let nav = SettingsMacNav()
        nav.back = .tasks
        nav.search = "github"

        var leftTo: [AppSection] = []

        // First Esc clears the visible sidebar search and stays in Settings.
        XCTAssertTrue(nav.handleEscape(sidebarVisible: true) { leftTo.append($0) })
        XCTAssertEqual(nav.search, "")
        XCTAssertTrue(leftTo.isEmpty)

        // Second Esc leaves Settings back to the prior section.
        XCTAssertTrue(nav.handleEscape(sidebarVisible: true) { leftTo.append($0) })
        XCTAssertEqual(leftTo, [.tasks])

        // When the sidebar is collapsed, Esc leaves Settings immediately rather than clearing a hidden query.
        nav.back = .projects
        nav.search = "hidden"
        XCTAssertTrue(nav.handleEscape(sidebarVisible: false) { leftTo.append($0) })
        XCTAssertEqual(leftTo, [.tasks, .projects])
    }

    func testSettingsNavEscapePopsSubpageBeforeLeavingSettings() {
        let nav = SettingsMacNav()
        nav.back = .agents
        nav.search = "proxy"

        var subpageOpen = true
        var leftTo: [AppSection] = []

        // 1st Esc clears visible search while keeping the sub-page open.
        XCTAssertTrue(nav.handleEscape(sidebarVisible: true, popSubpage: {
            guard subpageOpen else { return false }
            subpageOpen = false
            return true
        }) { leftTo.append($0) })
        XCTAssertEqual(nav.search, "")
        XCTAssertTrue(subpageOpen)
        XCTAssertTrue(leftTo.isEmpty)

        // 2nd Esc pops the open machine sub-page instead of leaving Settings.
        XCTAssertTrue(nav.handleEscape(sidebarVisible: true, popSubpage: {
            guard subpageOpen else { return false }
            subpageOpen = false
            return true
        }) { leftTo.append($0) })
        XCTAssertFalse(subpageOpen)
        XCTAssertTrue(leftTo.isEmpty)

        // 3rd Esc leaves Settings back to the prior section.
        XCTAssertTrue(nav.handleEscape(sidebarVisible: true, popSubpage: {
            guard subpageOpen else { return false }
            subpageOpen = false
            return true
        }) { leftTo.append($0) })
        XCTAssertEqual(leftTo, [.agents])
    }

    func testSettingsWindowEscapeClosesHostingWindow() throws {
        let window = makeWindow()
        window.orderFront(nil)
        let esc = try keyEvent(window: window)

        var closed = false
        let handled = MacEscapeKeyHandling.handleEscape(esc, in: window, isEnabled: { true }) { hostWindow in
            hostWindow.close()
            closed = true
            return true
        }
        XCTAssertTrue(handled)
        XCTAssertTrue(closed)
        XCTAssertFalse(window.isVisible)
    }

    func testScrollPositionRoundTripWithTopContentInsetAndClamping() {
        let scrollView = NSScrollView(frame: NSRect(x: 0, y: 0, width: 320, height: 500))
        scrollView.automaticallyAdjustsContentInsets = false
        scrollView.contentInsets = NSEdgeInsets(top: 44, left: 0, bottom: 0, right: 0)
        let doc = FlippedView(frame: NSRect(x: 0, y: 0, width: 320, height: 2000))
        scrollView.documentView = doc

        // Start at top (origin.y == -44 because of the 44pt top header inset).
        scrollView.contentView.scroll(to: NSPoint(x: 0, y: -44))
        XCTAssertEqual(MacScrollPositionLogic.offsetFromTop(in: scrollView), 0, accuracy: 0.5)

        // Scroll down 620pt below top, read offset, reset to top (simulating remount), and restore.
        scrollView.contentView.scroll(to: NSPoint(x: 0, y: -44 + 620))
        let saved = MacScrollPositionLogic.offsetFromTop(in: scrollView)
        XCTAssertEqual(saved, 620, accuracy: 0.5)

        scrollView.contentView.scroll(to: NSPoint(x: 0, y: -44))
        XCTAssertTrue(MacScrollPositionLogic.restoreOffsetFromTop(saved, in: scrollView))
        XCTAssertEqual(MacScrollPositionLogic.offsetFromTop(in: scrollView), 620, accuracy: 0.5)
        XCTAssertEqual(scrollView.contentView.bounds.origin.y, 576, accuracy: 0.5)

        // If the document is shorter than the saved offset, restore clamps cleanly to max scrollable.
        doc.frame = NSRect(x: 0, y: 0, width: 320, height: 600)
        scrollView.contentView.scroll(to: NSPoint(x: 0, y: -44))
        XCTAssertFalse(MacScrollPositionLogic.restoreOffsetFromTop(620, in: scrollView))
        // maxScrollable = 600 + 44 - 500 = 144 -> origin.y = -44 + 144 = 100.
        XCTAssertEqual(MacScrollPositionLogic.offsetFromTop(in: scrollView), 144, accuracy: 0.5)
        XCTAssertEqual(scrollView.contentView.bounds.origin.y, 100, accuracy: 0.5)
    }

    func testScrollPositionRoundTripForNonFlippedDocumentView() {
        let scrollView = NSScrollView(frame: NSRect(x: 0, y: 0, width: 320, height: 400))
        scrollView.automaticallyAdjustsContentInsets = false
        scrollView.contentInsets = NSEdgeInsets(top: 20, left: 0, bottom: 0, right: 0)
        scrollView.documentView = NonFlippedView(frame: NSRect(x: 0, y: 0, width: 320, height: 1200))

        // Top origin for non-flipped = 1200 + 20 - 400 = 820.
        scrollView.contentView.scroll(to: NSPoint(x: 0, y: 820))
        XCTAssertEqual(MacScrollPositionLogic.offsetFromTop(in: scrollView), 0, accuracy: 0.5)

        XCTAssertTrue(MacScrollPositionLogic.restoreOffsetFromTop(300, in: scrollView))
        XCTAssertEqual(scrollView.contentView.bounds.origin.y, 520, accuracy: 0.5)
        XCTAssertEqual(MacScrollPositionLogic.offsetFromTop(in: scrollView), 300, accuracy: 0.5)
    }

    func testScrollPositionStoreRestoresUnlessSelectionChangedExternally() {
        let store = MacScrollPositionStore()
        let key = "sessions|ws-1|open|"

        // Zero offset at top does not schedule a restore.
        store.save(offsetFromTop: 0, selectionToken: "s1", for: key)
        XCTAssertNil(store.offsetToRestore(for: key, currentSelectionToken: "s1"))

        // Non-zero offset restores when returning to the same selection (e.g. Esc from Settings).
        store.save(offsetFromTop: 480, selectionToken: "s1", for: key)
        XCTAssertEqual(store.offsetToRestore(for: key, currentSelectionToken: "s1"), 480)
        XCTAssertEqual(store.offsetToRestore(for: key, currentSelectionToken: nil), 480)

        // External selection change (e.g. jumping to another session via ⌘K) skips stale restore.
        XCTAssertNil(store.offsetToRestore(for: key, currentSelectionToken: "s99"))
    }
}
