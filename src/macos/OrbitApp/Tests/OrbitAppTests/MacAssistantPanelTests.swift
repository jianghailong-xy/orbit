#if os(macOS)
import AppKit
import SwiftUI
import XCTest
import OrbitKit
@testable import OrbitApp

/// The Orbit Assistant in the real `MainView` over a stub server (docs/mocks/assistant-native, section 1): its entrance
/// at the sidebar's foot, its turns with the window's other right-hand panels, and a change that waits for the person.
/// `testPictures` writes PNGs, light and dark, to `src/macos/build/evidence/assistant-panel/` (gitignored).
@MainActor
final class MacAssistantPanelTests: XCTestCase {
    /// One no real account uses, so no transcript this Mac keeps stands in for the stub's.
    private static let session = "assistant-panel-S1"
    private static let approve = "POST /api/help/ask/a1/actions/x1/approve"

    // MARK: the entrance

    func testNoEntranceWhenTheServerHasNoAssistant() async throws {
        for capabilities in [#"{"helpAsk":{"enabled":false}}"#, "{}"] {
            try await shell(capabilities: capabilities) { app, window, _ in
                XCTAssertFalse(app.assistantAvailable)
                XCTAssertNil(find("Orbit Assistant", window), "an entrance with \(capabilities)")
                app.toggleMacAssistant()
                XCTAssertFalse(app.macAssistantOpen)
                XCTAssertEqual(app.assistant?.panel.isOpen, false)
            }
        }
    }

    func testTheEntranceOpensAndClosesThePanel() async throws {
        for collapsed in [false, true] {
            try await shell(collapsed: collapsed) { app, window, _ in
                try await press("Orbit Assistant", window)
                XCTAssertTrue(app.macAssistantOpen)
                XCTAssertNotNil(find("Hi Dana. What can I help with?", window))
                try await press("Orbit Assistant", window)
                XCTAssertFalse(app.macAssistantOpen)
                XCTAssertNil(find("Past conversations", window))
            }
        }
    }

    /// Esc closes the card of past conversations, then the assistant alone: the panel under it stays.
    func testEscClosesTheHistoryThenThePanel() async throws {
        try await shell { app, window, _ in
            let panel = try XCTUnwrap(app.assistant?.panel)
            app.toggleMacSessionSettings()
            app.toggleMacAssistant()
            await panel.showHistory(true)
            try await pump(0.8)
            try await escape(window)
            XCTAssertFalse(panel.showsHistory)
            XCTAssertTrue(app.macAssistantOpen)
            try await escape(window)
            XCTAssertFalse(app.macAssistantOpen)
            XCTAssertNotNil(find(Self.closeSettings, window), "Esc closed the covered panel too")
        }
    }

    private func escape(_ window: NSWindow) async throws {
        NSApp.sendEvent(try XCTUnwrap(NSEvent.keyEvent(
            with: .keyDown, location: .zero, modifierFlags: [], timestamp: 0, windowNumber: window.windowNumber, context: nil,
            characters: "\u{1B}", charactersIgnoringModifiers: "\u{1B}", isARepeat: false, keyCode: MacEscapeKeyHandling.escapeKeyCode)))
        try await pump(0.6)
    }

    // MARK: the head

    /// Share is for a conversation; ◷'s card is over it, picks another and starts a new one.
    func testTheHeadSharesAndListsPastConversations() async throws {
        try await shell { app, window, _ in
            let store = try XCTUnwrap(app.assistant), panel = store.panel
            app.toggleMacAssistant()
            try await pump(1)
            XCTAssertNil(find("Share…", window), "a new conversation has nothing to share")
            XCTAssertNil(find("New conversation", window))
            try await press("Past conversations", window)
            XCTAssertNotNil(find("Send", window), "the conversation is not under the card")
            let greeting = try XCTUnwrap(top("Hi Dana. What can I help with?", window))
            XCTAssertGreaterThan(try XCTUnwrap(top("New conversation", window)), greeting, "the card is not under ◷")
            try await press("Let build-box run 6 sessions at once", window)
            XCTAssertEqual(panel.askID, "a1")
            XCTAssertFalse(panel.showsHistory)
            XCTAssertNotNil(find("Share…", window))
            try await press("Past conversations", window)
            try await press("New conversation", window)
            XCTAssertNil(panel.askID)
            XCTAssertFalse(panel.showsHistory)
        }
    }

    /// Settings' sidebar has no ✦, so there the panel has its own way out.
    func testABackArrowClosesThePanelWhereTheEntranceIsNotShown() async throws {
        try await shell { app, window, _ in
            app.selectedSection = .settings
            app.toggleMacAssistant()
            try await pump(1)
            try await press("Close assistant", window)
            XCTAssertFalse(app.macAssistantOpen)
        }
    }

    // MARK: turns with the other right-hand panels

    func testThePanelCoversAnotherAndBringsItBack() async throws {
        try await shell { app, window, _ in
            app.toggleMacSessionSettings()
            try await pump(0.6)
            XCTAssertNotNil(find(Self.closeSettings, window))

            app.toggleMacAssistant()
            try await pump(0.6)
            XCTAssertNotNil(find("Past conversations", window))
            XCTAssertNil(find(Self.closeSettings, window), "two panels at the window's right")

            XCTAssertNil(find("Close assistant", window), "a back arrow beside the ✦ that closes the panel")
            try await press("Orbit Assistant", window)
            XCTAssertNil(find("Past conversations", window))
            XCTAssertNotNil(find(Self.closeSettings, window), "the covered panel did not come back")
        }
    }

    func testThePanelGivesWayToAPanelThePersonOpens() async throws {
        try await shell { app, window, _ in
            app.toggleMacAssistant()
            app.toggleMacSessionSettings()
            try await pump(0.6)
            XCTAssertFalse(app.macAssistantOpen)
            XCTAssertNil(find("Past conversations", window))
            XCTAssertNotNil(find(Self.closeSettings, window))

            // Covered, its own button brings it out instead of closing it.
            app.toggleMacAssistant()
            app.toggleMacSessionSettings()
            XCTAssertFalse(app.macAssistantOpen)
            XCTAssertNotNil(app.macSessionSettingsID)
        }
    }

    func testAPageChatTakesTurnsWithThePanel() async throws {
        try await shell { app, _, _ in
            let chat = try XCTUnwrap(app.driveChat)
            app.pressPageChatButton(chat, scope: DriveChatLogic.scope)
            XCTAssertTrue(app.pageChatShowing(chat))

            app.toggleMacAssistant()
            XCTAssertFalse(app.pageChatShowing(chat))
            app.closeMacAssistant()
            XCTAssertTrue(app.pageChatShowing(chat), "the covered chat did not come back")

            app.toggleMacAssistant()
            app.pressPageChatButton(chat, scope: DriveChatLogic.scope)
            XCTAssertFalse(app.macAssistantOpen)
            XCTAssertTrue(app.pageChatShowing(chat))
        }
    }

    // MARK: a proposed change

    func testNothingIsAppliedWithoutAPress() async throws {
        try await shell { app, window, stub in
            let panel = try XCTUnwrap(app.assistant?.panel)
            app.toggleMacAssistant()
            await panel.pick("a1")
            try await pump(1)
            XCTAssertNotNil(find("Apply", window))
            // Read, scrolled past, closed and opened again: still only proposed.
            app.closeMacAssistant()
            app.toggleMacAssistant()
            try await pump(1)
            XCTAssertEqual(stub.requests.filter { $0.hasPrefix("POST /api/help") }, [])
            XCTAssertEqual(panel.conversation?.actions.first?.state, .pending)

            try await press("Apply", window)
            XCTAssertEqual(stub.requests.filter { $0.hasPrefix("POST /api/help") }, [Self.approve])
            XCTAssertEqual(panel.conversation?.actions.first?.state, .approved)
            XCTAssertNil(find("Apply", window))
        }
    }

    /// Asking, a follow-up with an image, and every other card's button, each pressed in the window.
    func testEveryPressReachesTheServer() async throws {
        try await shell { app, window, stub in
            let store = try XCTUnwrap(app.assistant), panel = store.panel
            func posts() -> [String] { stub.requests.filter { $0.hasPrefix("POST /api/help/ask") } }
            app.toggleMacAssistant()
            try await pump(1)

            try await press("Why is my session waiting?", window)
            XCTAssertEqual(posts().last, "POST /api/help/ask")
            XCTAssertEqual(panel.askID, "a5", "the new conversation is not on screen")

            let image = NSImage(size: NSSize(width: 40, height: 40), flipped: false) { NSColor.systemTeal.setFill(); $0.fill(); return true }
            store.stage(try XCTUnwrap(image.orbitPNGData()), type: .png, filename: "login.png")
            panel.text = "It still loops"
            try await pump(1.2)
            XCTAssertEqual(store.images.map(\.remoteID), ["i1"])
            XCTAssertNotNil(find("Reads your images · they go with a report", window))
            try picture("light-image-attached", window)
            try await press("Send", window)
            XCTAssertEqual(posts().last, "POST /api/help/ask/a5/messages")
            XCTAssertEqual(store.images.count, 0)
            XCTAssertEqual(panel.text, "")

            try await press("No", window)
            try await pump(0.8)
            try await press("Ask your admin", window)
            XCTAssertEqual(posts().last, "POST /api/help/ask/a5/admin")

            for (ask, button, request) in [("a1", "Dismiss", "actions/x1/dismiss"), ("a2", "Collect", "checks"),
                                           ("a3", "Discard", "checks/c1/discard"), ("a3", "Send to the assistant", "checks/c1/send"),
                                           ("a4", "Confirm and send", "feedback/f1")] {
                await panel.pick(ask)
                try await pump(1)
                let before = posts().count
                try await press(button, window)
                XCTAssertEqual(Array(posts().dropFirst(before)), ["POST /api/help/ask/\(ask)/\(request)"], button)
                if button == "Dismiss" { XCTAssertNotNil(find("Dismissed. Nothing was changed.", window)) }
            }
            XCTAssertNotNil(find("Your bug report", window))
            XCTAssertNotNil(find("Sent", window))
            XCTAssertNil(find("Did this answer it?", window))
        }
    }

    // MARK: a report

    /// From the first unread one down, each unread one marked New, the read one folded, nobody named, and no question under it.
    func testASentReportsUpdates() async throws {
        try await shell { app, window, stub in
            let panel = try XCTUnwrap(app.assistant?.panel)
            app.toggleMacAssistant()
            await panel.pick("a6")
            try await pump(1.5)
            XCTAssertNotNil(find("Your bug report", window))
            XCTAssertNotNil(find("Resolved", window))
            let newest = try XCTUnwrap(top("Marked as", window)), older = try XCTUnwrap(top("Found the cause.", window))
            XCTAssertLessThan(newest, older, "the newest is not last")
            XCTAssertNotNil(find("New", window))
            XCTAssertNil(find("Thanks, I can see it too.", window))
            XCTAssertNil(find("Alex Li", window))
            XCTAssertNil(find("Did this answer it?", window))
            XCTAssertEqual(stub.requests.filter { $0.hasSuffix("/read") }, ["POST /api/help/ask/a6/feedback/f2/updates/u3/read"])

            try await press("Show 1 earlier message", window)
            XCTAssertGreaterThan(try XCTUnwrap(top("Thanks, I can see it too.", window)), try XCTUnwrap(top("Found the cause.", window)))
            XCTAssertNil(find("Show 1 earlier message", window))
            try await press("Show what was sent", window)
            XCTAssertNotNil(find("Hide what was sent", window))
        }
    }

    /// The person's own reply is no news to them, the box opens as it is used, and what it sent stands in the list.
    func testAReplyOnAReport() async throws {
        try await shell { app, window, stub in
            let store = try XCTUnwrap(app.assistant), panel = store.panel
            func posts() -> [String] { stub.requests.filter { $0.hasPrefix("POST /api/help/ask") } }
            app.toggleMacAssistant()
            await panel.pick("a8")
            try await pump(1.5)
            XCTAssertNotNil(find("You", window))
            XCTAssertNotNil(find("Admins", window))
            XCTAssertNil(find("New", window), "their own reply shows as unread")
            XCTAssertNil(find("Reply", window), "the box is open before it is used")
            XCTAssertEqual(posts(), [])

            let card = try XCTUnwrap(panel.conversation?.feedback.first)
            store.replies[card.id] = .init(text: "A new session works.")
            try await pump(0.6)
            XCTAssertNotNil(find("The admins see it", window))
            XCTAssertEqual(posts(), [], "sent without a press")
            try await press("Reply", window)
            XCTAssertEqual(posts(), ["POST /api/help/ask/a8/feedback/f8/replies"])
            XCTAssertNotNil(find("A new session works.", window))
            XCTAssertNil(store.replies[card.id])
            XCTAssertNil(find("Reply", window))
            XCTAssertNil(find("New", window))
        }
    }

    /// A reply the assistant drafted names its report, or asks which one, and goes only on the person's press.
    func testADraftedReplyWaitsForAPress() async throws {
        try await shell { app, window, stub in
            let store = try XCTUnwrap(app.assistant), panel = store.panel
            func posts() -> [String] { stub.requests.filter { $0.hasPrefix("POST /api/help/ask") } }
            app.toggleMacAssistant()
            await panel.pick("a9")
            try await pump(1.5)
            XCTAssertNotNil(find("Reply to the admins", window))
            XCTAssertNotNil(find("About: Recaps stop in long sessions", window))
            app.closeMacAssistant()
            app.toggleMacAssistant()
            try await pump(1)
            XCTAssertEqual(posts(), [], "sent without a press")
            try await press("Confirm and send", window)
            XCTAssertEqual(posts(), ["POST /api/help/ask/a9/replies/p1"])
            XCTAssertNotNil(find("✓ Reply sent to the admins", window))
            XCTAssertNil(find("Confirm and send", window))
            XCTAssertNil(find("Did this answer it?", window))
            try await press("Open the discussion", window)
            try await pump(1)
            XCTAssertEqual(panel.askID, "a8")
            XCTAssertNil(store.wantedReport)

            await panel.pick("a10")
            try await pump(1)
            XCTAssertNil(find("Confirm and send", window))
            try await press("Recaps stop in long sessions", window)
            XCTAssertNotNil(find("About: Recaps stop in long sessions", window))
            try await press("Don't send", window)
            XCTAssertNil(find("About: Recaps stop in long sessions", window))
            XCTAssertEqual(posts().count, 1)
        }
    }

    /// A conversation opens at its end: an update above it is read once it is scrolled to.
    func testAnUpdateIsReadOnlyOnceItIsOnScreen() async throws {
        try await shell { app, window, stub in
            let store = try XCTUnwrap(app.assistant)
            func reads() -> [String] { stub.requests.filter { $0.hasSuffix("/read") } }
            app.toggleMacAssistant()
            await store.panel.pick("a7")
            try await pump(2)
            XCTAssertNotNil(find("Did this answer it?", window))
            XCTAssertEqual(reads(), [], "read before it was seen")
            store.wantedReport = "f3"
            try await pump(1.5)
            XCTAssertEqual(reads(), ["POST /api/help/ask/a7/feedback/f3/updates/u1/read"])
        }
    }

    /// A draft the conversation has a later card for cannot be sent until Show opens it, and then stays open.
    func testAnEarlierDraftFolds() async throws {
        try await shell { app, window, _ in
            let panel = try XCTUnwrap(app.assistant?.panel)
            app.toggleMacAssistant()
            await panel.pick("a6")
            try await pump(1.5)
            XCTAssertNotNil(find("Earlier draft, not sent", window))
            XCTAssertNil(find("Confirm and send", window))
            try await press("Show", window)
            XCTAssertNil(find("Earlier draft, not sent", window))
            XCTAssertNotNil(find("Confirm and send", window))
            app.closeMacAssistant()
            app.toggleMacAssistant()
            try await pump(1)
            XCTAssertNotNil(find("Confirm and send", window))
        }
    }

    // MARK: citations

    /// A citation in the text is its number's mark, which says its source, opens it, and copies as it was written.
    func testACitationIsItsSourcesNumber() async throws {
        let answer = HelpAskLogic.parseAnswer(
            "Raise it [1][2].\n\n| Limit | Where |\n| --- | --- |\n| Sessions | Settings [2] |\n\nSources:\n[1] [Limits](orbit:/help/m/a)\n[2] [Machines](orbit:/help/m/b)")
        let citations = HelpAskLogic.citations(answer, server: URL(string: "https://orbit.example.com"), l10n: OrbitL10n(.en))
        var opened: [String] = []
        // Until it is on, SwiftUI leaves the text views out of what accessibility sees.
        _ = NSApplication.shared.perform(NSSelectorFromString("accessibilitySetValue:forAttribute:"),
                                         with: kCFBooleanTrue, with: "AXEnhancedUserInterface")
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 420, height: 300), styleMask: [.titled],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.contentView = NSHostingView(rootView: MarkdownView(source: answer.body)
            .environment(\.citations, citations)
            .environment(\.openURL, OpenURLAction { opened.append($0.absoluteString); return .handled }))
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }
        try await pump(0.5)

        func textViews(_ view: NSView) -> [MacSelectableTextView] {
            (view as? MacSelectableTextView).map { [$0] } ?? view.subviews.flatMap(textViews)
        }
        let views = textViews(try XCTUnwrap(window.contentView))
        XCTAssertEqual(views.map { MacSelectableTextView.plainText(for: $0.attributedString()) }.sorted(),
                       ["Raise it [1] [2].", "Settings [2]"])
        for view in views {
            XCTAssertFalse(view.string.contains("["), "brackets in the text drawn")
            let text = view.attributedString()
            text.enumerateAttribute(.orbitCitation, in: NSRange(location: 0, length: text.length)) { words, range, _ in
                guard words != nil, let container = view.textContainer else { return }
                let rect = view.proseLayoutManager.boundingRect(forGlyphRange: range, in: container)
                guard let hit = view.linkAt(localPoint: NSPoint(x: rect.midX, y: rect.midY)) else {
                    return XCTFail("nothing to press at \(range)")
                }
                _ = view.delegate?.textView?(view, clickedOnLink: hit.link, at: hit.charIndex)
            }
        }
        XCTAssertEqual(opened.sorted(), ["https://orbit.example.com/help/m/a", "https://orbit.example.com/help/m/b",
                                         "https://orbit.example.com/help/m/b"])
        XCTAssertNotNil(find("Source 1: Limits", window), "VoiceOver is not told the source")
        XCTAssertNotNil(find("Source 2: Machines", window))
    }

    // MARK: pictures

    func testPictures() async throws {
        for dark in [false, true] {
            let look = dark ? "dark" : "light"
            for collapsed in [false, true] {
                try await shell(collapsed: collapsed, dark: dark) { app, window, _ in
                    let sidebar = collapsed ? "collapsed" : "open"
                    try picture("\(look)-entrance-sidebar-\(sidebar)", window)
                    app.toggleMacAssistant()
                    try await pump(1.5)
                    try picture("\(look)-new-conversation-sidebar-\(sidebar)", window)
                }
            }
            try await shell(dark: dark) { app, window, _ in
                let panel = try XCTUnwrap(app.assistant?.panel)
                app.toggleMacAssistant()
                await panel.pick("a1")
                try await pump(1.5)
                try picture("\(look)-change-before-apply", window)
                try await press("Apply", window)
                try await pump(0.5)
                try picture("\(look)-change-after-apply", window)
                for (ask, name) in [("a2", "checks-offered"), ("a3", "checks-collected"), ("a4", "feedback"), ("a6", "feedback-updates-and-earlier-draft"), ("a5", "sources")] {
                    await panel.pick(ask)
                    try await pump(1.5)
                    if ask == "a5" {
                        try await press("No", window)
                        try await pump(1)
                    }
                    try picture("\(look)-\(name)", window)
                }
                await panel.pick("a1")
                await panel.showHistory(true)
                try await pump(1)
                try picture("\(look)-history", window)
                await panel.showHistory(false)
                app.assistant?.sharing = true
                try await pump(2)
                try picture("\(look)-share", try XCTUnwrap(window.attachedSheet))
                app.assistant?.sharing = false
                try await pump(1)
                app.selectedSection = .settings
                try await pump(1)
                try picture("\(look)-settings-back", window)
            }
        }
    }

    /// The discussion, the reply box and the drafted reply, as docs/mocks/user-feedback-replies draws them.
    func testDiscussionPictures() async throws {
        for dark in [false, true] {
            let look = dark ? "dark" : "light"
            try await shell(dark: dark) { app, window, _ in
                let store = try XCTUnwrap(app.assistant), panel = store.panel
                app.toggleMacAssistant()
                await panel.pick("a11")
                try await pump(1.5)
                try picture("\(look)-discussion", window)
                store.replies["f11"] = .init(text: "Thanks, a new session works.")
                try await pump(1)
                try picture("\(look)-discussion-reply-typed", window)
                store.replies["f11"] = nil
                for (ask, name) in [("a9", "drafted-reply"), ("a10", "drafted-reply-which")] {
                    await panel.pick(ask)
                    try await pump(1.5)
                    try picture("\(look)-\(name)", window)
                }
                await panel.pick("a9")
                try await pump(1)
                try await press("Confirm and send", window)
                try picture("\(look)-drafted-reply-sent", window)
            }
        }
    }

    /// The empty question box without the cursor and with it, and typed words, which keep their own colour.
    func testQuestionBoxPictures() async throws {
        for dark in [false, true] {
            let look = dark ? "dark" : "light"
            try await shell(dark: dark) { app, window, _ in
                app.toggleMacAssistant()
                try await pump(1.5)
                let store = try XCTUnwrap(app.assistant)
                window.makeFirstResponder(nil)
                try await pump(0.5)
                try picture("\(look)-box-empty", window)
                store.wantsFocus = true
                try await pump(1)
                XCTAssertTrue(window.firstResponder is NSText, "the question box did not take the cursor")
                try picture("\(look)-box-empty-cursor", window)
                store.panel.text = "Why is build-box slow?"
                try await pump(0.5)
                try picture("\(look)-box-typed-cursor", window)
                window.makeFirstResponder(nil)
                try await pump(0.5)
                try picture("\(look)-box-typed", window)
                store.panel.text = ""
            }
        }
    }

    // MARK: the server

    private static let closeSettings = SessionSettingsPanel.close

    private static func at(_ minutesAgo: Double) -> String {
        let format = ISO8601DateFormatter()
        format.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return format.string(from: Date().addingTimeInterval(-minutesAgo * 60))
    }

    private func conversation(_ id: String, _ question: String, _ answer: String, card: String = "null", rest: String = "") -> Data {
        Data(#"""
        {"id":"\#(id)","title":"\#(question)","page":{"route":"/tasks","label":"Tasks","errors":[]},"status":"answered","createdAt":"\#(Self.at(9))",
         "messages":[{"role":"user","text":"\#(question)","at":"\#(Self.at(9))"},
                     {"role":"assistant","text":"\#(answer)","at":"\#(Self.at(8))","card":\#(card)}]\#(rest)}
        """#.utf8)
    }

    private func change(_ state: String) -> Data {
        let decided = state == "pending" ? "null" : "\"\(Self.at(0))\""
        return conversation("a1", "Let build-box run 6 sessions at once",
                            "build-box runs at most **4** sessions at once now, and 2 are waiting. It can go up to 6.",
                            card: #"{"kind":"change-setting","actionId":"x1"}"#, rest: #"""
        ,"actions":[{"id":"x1","kind":"change-setting","state":"\#(state)","title":"Change a setting","reason":"","decidedAt":\#(decided),
                     "setting":{"key":"machineSessions","title":"build-box · Max concurrent","from":4,"to":6}}]
        """#)
    }

    private func routes(_ capabilities: String) -> [String: Data] {
        let session = #"{"id":"\#(Self.session)","title":"Fix the login redirect","status":"AWAITING_INPUT","phase":"IDLE","agentId":"ws1","engine":"claude","createdAt":"\#(Self.at(60))","updatedAt":"\#(Self.at(5))","lastTurnAt":"\#(Self.at(5))","lifecycleState":"OPEN"}"#
        let events = #"{"events":[{"seq":1,"type":"user","turnId":"t1","payload":{"text":"The login page sends people back to itself."}},{"seq":2,"type":"assistant","turnId":"t1","payload":{"text":"The redirect kept the old path. It now goes to the page they came from."}}],"hasMore":false}"#
        let offer = #"""
        {"kind":"check-machine","offer":{"machineId":"r1","machine":"build-box","items":[
          {"name":"runner-log","label":"Runner log","note":"The last 200 lines, with secrets removed","selected":true},
          {"name":"disk","label":"Free disk space","note":"How full the workspace's disk is","selected":true},
          {"name":"engine-login","engine":"claude","label":"Claude sign-in","note":"Whether it is signed in, not the token","selected":false}]}}
        """#
        let collected = #"""
        ,"checks":[{"id":"c1","machineId":"r1","machine":"build-box","state":"collected","askedAt":"\#(Self.at(7))","collectedAt":"\#(Self.at(6))","results":[
          {"name":"runner-log","label":"Runner log","lines":["12:01 connected","12:04 session started","12:09 no space left on device"]},
          {"name":"disk","label":"Free disk space","facts":{"freeGb":2,"totalGb":256}},
          {"name":"engine-login","engine":"claude","label":"Claude sign-in","facts":{"signedIn":true}}]}]
        """#
        func report(_ state: String) -> String { #"""
        ,"feedback":[{"id":"f1","state":"\#(state)","feedback":"bug","title":"Login sends people back to itself","receivable":true,"attachmentIds":[],
          "status":\#(state == "sent" ? "\"new\"" : "null"),"report":"What I did\nSigned in from a shared link.\n\nWhat happened\nThe login page opened again."}]
        """# }
        func feedback(_ state: String) -> Data {
            conversation("a4", "The login page loops", "That looks like a bug in Orbit. I wrote it up for your admins.",
                         card: #"{"kind":"send-feedback","feedbackId":"f1"}"#, rest: report(state))
        }
        let twoCards = Data(#"""
        {"id":"a6","title":"The login page loops","page":null,"status":"answered","createdAt":"\#(Self.at(9))","messages":[
          {"role":"user","text":"The login page loops","at":"\#(Self.at(9))"},
          {"role":"assistant","text":"I wrote it up for your admins.","at":"\#(Self.at(8))","card":{"kind":"send-feedback","feedbackId":"f1"}},
          {"role":"user","text":"Only from a shared link","at":"\#(Self.at(7))"},
          {"role":"assistant","text":"Then this says it better.","at":"\#(Self.at(6))","card":{"kind":"send-feedback","feedbackId":"f2"}}],
         "feedback":[
          {"id":"f1","state":"offered","feedback":"bug","title":"Login loops","receivable":true,"report":"What happened\nThe login page opened again."},
          {"id":"f2","state":"sent","feedback":"bug","title":"Login sends people back to itself from a shared link","receivable":true,"status":"resolved","sentAt":"\#(Self.at(5))",
           "report":"What I did\nSigned in from a shared link.\n\nWhat happened\nThe login page opened again.","updates":[
            {"id":"u1","note":"Thanks, I can see it too.","status":null,"by":"Alex Li","agent":false,"at":"\#(Self.at(4))","read":true},
            {"id":"u2","note":"Found the cause.","status":null,"by":"Alex Li","agent":true,"at":"\#(Self.at(3))","read":false},
            {"id":"u3","note":null,"status":"resolved","by":"Alex Li","agent":true,"at":"\#(Self.at(2))","read":false}]}]}
        """#.utf8)
        let long = (1...80).map { "Line \($0)." }.joined(separator: #"\n\n"#)
        let readLater = Data(#"""
        {"id":"a7","title":"The login page loops","page":null,"status":"answered","createdAt":"\#(Self.at(9))","messages":[
          {"role":"user","text":"The login page loops","at":"\#(Self.at(9))"},
          {"role":"assistant","text":"I wrote it up.","at":"\#(Self.at(8))","card":{"kind":"send-feedback","feedbackId":"f3"}},
          {"role":"user","text":"Something long","at":"\#(Self.at(7))"},
          {"role":"assistant","text":"\#(long)","at":"\#(Self.at(6))"}],
         "feedback":[{"id":"f3","state":"sent","feedback":"bug","title":"Login loops","status":"new","sentAt":"\#(Self.at(8))","report":"It loops.",
           "updates":[{"id":"u1","note":"Found the cause.","at":"\#(Self.at(3))","read":false}]}]}
        """#.utf8)
        func said(_ id: String, _ note: String, mine: Bool = false, read: Bool = true, status: String = "null", at: Double) -> String {
            #"{"id":"\#(id)","note":\#(note.isEmpty ? "null" : "\"\(note)\""),"status":\#(status),"sender":\#(mine),"by":"Alex Li","agent":false,"at":"\#(Self.at(at))","read":\#(read)}"#
        }
        func discussion(_ id: String, _ feedback: String, status: String, _ updates: [String]) -> Data {
            conversation(id, "Recaps stop after a day", "That is a bug. I drafted a report.", card: #"{"kind":"send-feedback","feedbackId":"\#(feedback)"}"#, rest: #"""
            ,"feedback":[{"id":"\#(feedback)","state":"sent","feedback":"bug","title":"Recaps stop in long sessions","receivable":true,"attachmentIds":[],"status":"\#(status)",
              "sentAt":"\#(Self.at(7))","report":"What happened\nThe recap never comes.","updates":[\#(updates.joined(separator: ","))]}]
            """#)
        }
        let answered = [said("u1", "Found the cause.", at: 6), said("r1", "It still stops.", mine: true, read: false, at: 5)]
        let whole = [said("u1", "Thanks, I can see it too.", status: #""planned""#, at: 6),
                     said("u2", "The fix is out. Does a long session still lose its recap?", at: 5),
                     said("u3", "It works in a new session. An old one still stops after a day.", mine: true, at: 4),
                     said("u4", "Old sessions keep the old timer. Start a new one for now.", read: false, at: 3),
                     said("u5", "", read: false, status: #""resolved""#, at: 2)]
        func draftedReply(_ id: String, _ state: String, which: Bool = false) -> Data {
            func about(_ feedback: String, _ title: String) -> String { #"{"askId":"a8","feedbackId":"\#(feedback)","title":"\#(title)","status":"planned"}"# }
            let named = about("f8", "Recaps stop in long sessions")
            return conversation(id, "Tell them a new session works", "I drafted a reply. It goes to the admins once you confirm.",
                                card: #"{"kind":"reply-feedback","replyId":"p1","feedbackId":null,"note":"A new session works. Thanks for the quick fix."}"#, rest: #"""
            ,"replies":[{"id":"p1","state":"\#(state)","note":"A new session works. Thanks for the quick fix.","report":\#(which ? "null" : named),
              "choices":[\#(which ? about("f9", "Pasting an image does nothing") + "," + named : "")],"sentAt":\#(state == "sent" ? "\"\(Self.at(0))\"" : "null")}]
            """#)
        }
        let sources = conversation("a5", "How do I add a second machine?",
                                   #"Run the install command on it, then pick it for a workspace [1][2].\n\n[Machines](orbit:/settings/machines)\n\nSources:\n[1] [Add a second machine](orbit:/help/machines/add-a-machine)\n[2] [Pick where a workspace runs](orbit:/help/workspaces/pick-a-machine)"#)
        return [
            "/api/auth/capabilities": Data(capabilities.utf8),
            "/api/agents": Data(#"[{"id":"ws1","name":"orbit-ws01","runnerId":"r1"}]"#.utf8),
            "/api/sessions": Data("[\(session)]".utf8),
            "/api/sessions/\(Self.session)": Data(session.utf8),
            "/api/sessions/\(Self.session)/events/page": Data(events.utf8),
            "/api/help/ask/updates": Data(#"{"reports":[]}"#.utf8),
            "/api/help/ask/conversations": Data(#"""
            {"questions":[
              {"id":"a1","title":"Let build-box run 6 sessions at once","origin":"Tasks","outcome":"answered","createdAt":"\#(Self.at(9))"},
              {"id":"a2","title":"Why is build-box slow?","origin":"Machines","outcome":"working","createdAt":"\#(Self.at(40))"},
              {"id":"a4","title":"The login page loops","origin":null,"outcome":"failed","createdAt":"\#(Self.at(60 * 30))"},
              {"id":"a5","title":"How do I add a second machine?","origin":"Settings","outcome":"with-admin","createdAt":"\#(Self.at(60 * 80))","sentTo":"Alex Li"}]}
            """#.utf8),
            "/api/help/ask/a1": change("pending"),
            Self.approve: change("approved"),
            "/api/help/ask/a1/share": Data(#"""
            {"link":{"id":"L1","kind":"ASK","token":"TestTokenNotARealLinkTestTokenNo","include":{},"expiresAt":null,"revokedAt":null,"viewCount":0,
             "lastViewedAt":null,"createdAt":"\#(Self.at(5))","updatedAt":"\#(Self.at(5))","state":"ACTIVE","stateReason":null,
             "root":{"id":"a1","title":"Let build-box run 6 sessions at once"}},"counts":{"messages":2}}
            """#.utf8),
            "/api/help/ask/a2": conversation("a2", "Why is build-box slow?", "I can't tell from here. The machine's own log and disk would say.", card: offer),
            "/api/help/ask/a3": conversation("a3", "Why is build-box slow?", "I can't tell from here. The machine's own log and disk would say.", card: offer, rest: collected),
            "/api/help/ask/a4": feedback("offered"),
            "/api/help/ask/a5": sources,
            "/api/help/ask/a6": twoCards,
            "/api/help/ask/a7": readLater,
            "/api/help/ask/a8": discussion("a8", "f8", status: "planned", answered),
            "POST /api/help/ask/a8/feedback/f8/replies": discussion("a8", "f8", status: "planned", answered + [said("r2", "A new session works.", mine: true, read: false, at: 0)]),
            "/api/help/ask/a9": draftedReply("a9", "offered"),
            "POST /api/help/ask/a9/replies/p1": draftedReply("a9", "sent"),
            "/api/help/ask/a10": draftedReply("a10", "offered", which: true),
            "/api/help/ask/a11": discussion("a11", "f11", status: "resolved", whole),
            "POST /api/help/ask/a11/feedback/f11/updates/u5/read": Data("{}".utf8),
            "POST /api/help/ask/a7/feedback/f3/updates/u1/read": Data("{}".utf8),
            "POST /api/help/ask/a6/feedback/f2/updates/u3/read": Data("{}".utf8),
            "/api/help/ask/a5/stuck": Data(#"{"admin":{"name":"Alex Li"},"sentToAdmin":null}"#.utf8),
            "POST /api/help/feedback": Data("{}".utf8),
            "POST /api/help/ask": Data(#"{"id":"a5"}"#.utf8),
            "POST /api/attachments": Data(#"{"id":"i1"}"#.utf8),
            "POST /api/help/ask/a5/messages": sources,
            "POST /api/help/ask/a5/admin": Data(#"{"taskId":"t1","adminName":"Alex Li","at":"\#(Self.at(0))"}"#.utf8),
            "POST /api/help/ask/a1/actions/x1/dismiss": change("dismissed"),
            "POST /api/help/ask/a2/checks": Data(#"{"id":"c2","machineId":"r1","machine":"build-box","state":"collecting","askedAt":"\#(Self.at(0))"}"#.utf8),
            "POST /api/help/ask/a3/checks/c1/discard": Data(#"{"id":"c1","machineId":"r1","machine":"build-box","state":"discarded","askedAt":"\#(Self.at(7))"}"#.utf8),
            "POST /api/help/ask/a3/checks/c1/send": conversation("a3", "Why is build-box slow?", "The disk is full: 2 GB of 256 GB is free."),
            "POST /api/help/ask/a4/feedback/f1": feedback("sent"),
        ]
    }

    // MARK: the shell

    /// The app signed in as Dana on a stub server, on a conversation, its window up and wide enough for the panel to dock
    /// with the sidebar open, as the board draws it.
    private func shell(capabilities: String = #"{"helpAsk":{"enabled":true}}"#, collapsed: Bool = false, dark: Bool = false,
                       _ body: (AppModel, NSWindow, ShotsStubServer) async throws -> Void) async throws {
        NSApplication.shared.setActivationPolicy(.regular)
        NSApplication.shared.activate(ignoringOtherApps: true)
        _ = NSApplication.shared.perform(NSSelectorFromString("accessibilitySetValue:forAttribute:"),
                                         with: kCFBooleanTrue, with: "AXEnhancedUserInterface")
        let defaults = UserDefaults.standard
        let saved = ["shell.sidebarVisible", "orbit.assistantWidth"].map { ($0, defaults.object(forKey: $0)) }
        defaults.set(!collapsed, forKey: "shell.sidebarVisible")
        defaults.removeObject(forKey: "orbit.assistantWidth")
        defer { for (key, value) in saved { defaults.set(value, forKey: key) } }

        let stub = try ShotsStubServer(routes: routes(capabilities))
        let url = try await stub.start()
        defer { stub.stop() }
        let app = AppModel()
        app.configureForShots(url)
        app.user = try JSONDecoder().decode(User.self, from: Data(#"{"id":"0190a000-0000-7000-8000-000000000001","email":"dana@acme.test","name":"Dana Reed"}"#.utf8))
        app.signedIn = true
        func select() {
            app.selectedSection = .agents
            app.selectedAgentID = "ws1"
            app.selectedAgentSessionID = Self.session
        }
        select()

        let controller = NSHostingController(rootView: MainView().environment(app).frame(minWidth: 820, minHeight: 520))
        controller.sceneBridgingOptions = [.toolbars, .title]
        let window = NSWindow(contentRect: NSRect(x: 0, y: 0, width: 1560, height: 860),
                              styleMask: [.titled, .closable, .miniaturizable, .resizable, .fullSizeContentView],
                              backing: .buffered, defer: false)
        window.isReleasedWhenClosed = false
        window.appearance = NSAppearance(named: dark ? .darkAqua : .aqua)
        window.contentViewController = controller
        window.setContentSize(NSSize(width: 1560, height: 860))
        window.makeKeyAndOrderFront(nil)
        defer { window.orderOut(nil) }
        try await pump(1.5)
        select()
        try await pump(1.5)
        try await body(app, window, stub)
        app.closeMacAssistant()
    }

    private func pump(_ seconds: Double) async throws {
        try await Task.sleep(nanoseconds: UInt64(seconds * 1_000_000_000))
    }

    /// The element that says exactly `text`. SwiftUI's elements answer these selectors without conforming to
    /// `NSAccessibilityProtocol`, so they are asked by name. A button wins over words that
    /// say the same, and of two buttons the one further right, where the panel is.
    private func find(_ text: String, _ window: NSWindow) -> NSObject? {
        var queue: [NSObject] = [window.contentView].compactMap { $0 }, seen = Set<ObjectIdentifier>(), found: NSObject?
        var button: (element: NSObject, x: CGFloat)?
        while !queue.isEmpty {
            let next = queue.removeFirst()
            guard seen.insert(ObjectIdentifier(next)).inserted else { continue }
            let element: AnyObject = next
            let says = ["accessibilityLabel", "accessibilityTitle", "accessibilityValue"].contains { name in
                let selector = NSSelectorFromString(name)
                let value = next.responds(to: selector) ? next.perform(selector)?.takeUnretainedValue() : nil
                let words = value as? String ?? (value as? NSAttributedString)?.string
                // A button of two lines says both, one after the other.
                return words == text || words?.hasPrefix("\(text), ") == true
            }
            if says {
                let x = element.accessibilityFrame?().minX ?? 0
                if element.accessibilityRole?() == .button, x > button?.x ?? -.infinity { button = (next, x) }
                found = found ?? next
            }
            let children: [Any]? = element.accessibilityChildren?()
            queue += (children ?? []).compactMap { $0 as? NSObject }
        }
        return button?.element ?? found
    }

    /// How high the element that says `text` stands on the screen.
    private func top(_ text: String, _ window: NSWindow) -> CGFloat? {
        let element: AnyObject? = find(text, window)
        return element?.accessibilityFrame?().maxY
    }

    private func press(_ text: String, _ window: NSWindow) async throws {
        let element: AnyObject = try XCTUnwrap(find(text, window), "no \(text) to press")
        XCTAssertEqual(element.accessibilityPerformPress?(), true, "\(text) did not take the press")
        try await pump(0.8)
    }

    private func picture(_ name: String, _ window: NSWindow) throws {
        var root = URL(fileURLWithPath: #filePath)
        while !FileManager.default.fileExists(atPath: root.appendingPathComponent("src/macos/OrbitApp/Package.swift").path) {
            root.deleteLastPathComponent()
        }
        let dir = root.appendingPathComponent("src/macos/build/evidence/assistant-panel")
        try FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let view = try XCTUnwrap(window.contentView?.superview ?? window.contentView)
        view.layoutSubtreeIfNeeded()
        let rep = try XCTUnwrap(view.bitmapImageRepForCachingDisplay(in: view.bounds))
        view.cacheDisplay(in: view.bounds, to: rep)
        try XCTUnwrap(rep.representation(using: .png, properties: [:])).write(to: dir.appendingPathComponent("\(name).png"))
    }
}
#endif
