import Foundation
import XCTest

/// Two words, two meanings. The project menu's link is the signed-in app address — something you
/// copy for yourself, so it reads `Copy Link` and goes to the pasteboard, not to the system share
/// sheet. `Share` is the public, read-only link, and the session page offers it on both platforms:
/// one sheet, opened from the nav-bar menu on iOS and from the window toolbar on macOS. On iOS the
/// session list's rows offer it as well.
///
/// SwiftUI doesn't exist on Linux, so nothing here compiles the shells. Each check reads the part of
/// the source it is about and asks which `#if` branch that part sits in: the branch is what decides
/// whether a platform gets the code at all.
final class ShareEntriesWiringTests: XCTestCase {
    private struct SourceMissing: Error, CustomStringConvertible {
        let path: String
        var description: String {
            "\(path) wasn't found above this test. If it moved, point this check at its new home — "
                + "don't delete the check."
        }
    }

    private func appSource(_ relative: String) throws -> String {
        let path = "src/macos/OrbitApp/Sources/OrbitApp/\(relative)"
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(path)
            if FileManager.default.fileExists(atPath: candidate.path) {
                return try String(contentsOf: candidate, encoding: .utf8)
            }
            dir.deleteLastPathComponent()
        }
        throw SourceMissing(path: path)
    }

    private func slice(_ text: String, from start: String, to end: String) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`")
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    /// The text without its comment lines, which are free to talk about what the code must not do.
    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    /// The conditional-compilation branches `needle` sits in, outermost first: `os(iOS)` inside an
    /// `#if os(iOS)`, `!os(iOS)` inside its `#else`. Empty means every platform compiles it.
    private func branches(of needle: String, in text: String,
                          file: StaticString = #filePath, line: UInt = #line) throws -> [String] {
        let at = try XCTUnwrap(text.range(of: needle), "no `\(needle)`", file: file, line: line)
        var stack: [String] = []
        for row in text[..<at.lowerBound].split(separator: "\n", omittingEmptySubsequences: false) {
            let directive = row.components(separatedBy: "//")[0].trimmingCharacters(in: .whitespaces)
            if directive.hasPrefix("#if ") {
                stack.append(String(directive.dropFirst(4)))
            } else if directive.hasPrefix("#elseif "), !stack.isEmpty {
                stack[stack.count - 1] = String(directive.dropFirst(8))
            } else if directive == "#else", let open = stack.popLast() {
                stack.append("!" + open)
            } else if directive == "#endif" {
                _ = stack.popLast()
            }
        }
        return stack
    }

    func testTheProjectMenuCopiesTheSignedInAddressInsteadOfSharingIt() throws {
        let view = code(try appSource("Views/ProjectsView.swift"))
        let menu = try slice(view, from: "private func menu(", to: "} label: {")
        let item = try slice(menu, from: "if let url = model.projectWebURL(document.id) {",
                             to: "model.showToast(l10n.t(OrbitL10n.Settings.sharedLinksLinkCopied))")
        XCTAssertTrue(item.contains("OrbitMenuAction(l10n.t(OrbitL10n.Settings.sharedLinksCopyLinkTitle), systemImage: \"link\")"), "Copy Link is a plain menu action")
        XCTAssertTrue(item.contains("PlatformPasteboard.copyString(url.absoluteString)"),
                      "Copy Link puts the project's app address on the pasteboard")
        XCTAssertFalse(menu.contains("ShareLink("),
                       "the signed-in address no longer goes to the system share sheet")
        XCTAssertFalse(menu.contains("\"Share link\""), "nor borrows the public link's word")
        // One menu for both apps: nothing in it is gated. Only where it is drawn differs: the phone's
        // toolbar item, and on the Mac the page's own head, where the web has it.
        XCTAssertFalse(menu.contains("#if"))
        XCTAssertEqual(try branches(of: "private func menu(", in: view), [])
        XCTAssertEqual(try branches(of: "ToolbarItem(placement: .primaryAction) { menu(store, document) }",
                                    in: view), ["os(iOS)"], "the phone carries it in its toolbar")
        let head = try slice(view, from: "private func macPresses(", to: "private func macNeverOpened(")
        XCTAssertTrue(head.contains("menu(store, document)"), "the Mac page header draws the same menu")
    }

    func testTheShareSheetIsCompiledForMacAsWellAsIOS() throws {
        let sheet = code(try appSource("Views/ShareSheet.swift"))
        XCTAssertEqual(try branches(of: "struct ShareSheet: View", in: sheet), [],
                       "the sheet is built for every platform, not for iOS only")
        // Open or change / Copy / Share / Turn off — the same four on both platforms, none behind a
        // branch.
        for action in ["api.putShareLink(kind, rootID, request)", "PlatformPasteboard.copyString(url.absoluteString)",
                       "ShareLink(item: url)", "api.turnOffShareLink(kind, rootID)"] {
            XCTAssertEqual(try branches(of: action, in: sheet), [], "`\(action)` is on both platforms")
        }
        // Only the chrome differs: the phone's inline title and nav-bar Done, the Mac's Done button.
        XCTAssertEqual(try branches(of: ".navigationBarTitleDisplayMode(.inline)", in: sheet), ["os(iOS)"])
        XCTAssertEqual(try branches(of: "ToolbarItem(placement: .topBarTrailing)", in: sheet), ["os(iOS)"])
        XCTAssertEqual(try branches(of: "ToolbarItem(placement: .confirmationAction)", in: sheet), ["!os(iOS)"])
    }

    func testTheMacSessionPageOpensTheSameSheetFromItsHeader() throws {
        // The Mac's session page is the console in the Agents detail pane.
        let agents = code(try appSource("Views/AgentsView.swift"))
        XCTAssertEqual(try branches(of: "ConsoleView(sessionID: sid, agentID:", in: agents), [])

        let console = code(try appSource("Views/Console/ConsoleView.swift"))
        XCTAssertEqual(try branches(of: "@State private var showShare = false", in: console), [],
                       "the flag the sheet reads exists on both platforms")
        let body = try slice(console, from: "private func consoleBody(", to: "struct TranscriptView: View {")

        // The Mac heads the conversation itself, as the web does (docs/mocks/macos-web-alignment, session row
        // "Header"): Share is a button of its own beside ⋯ in that header, not a window-toolbar item.
        let mac = try slice(console, from: "@ViewBuilder private var macHeader: some View {",
                            to: ".help(l10n.t(OrbitL10n.Sessions.transcriptShareHint))")
        XCTAssertEqual(try branches(of: "@ViewBuilder private var macHeader: some View {", in: console), ["os(macOS)"],
                       "the header is the macOS half of the nav bar's menu")
        XCTAssertTrue(mac.contains("Button { showShare = true }"))
        XCTAssertTrue(mac.contains("SessionHeaderShareIcon()"))
        XCTAssertTrue(mac.contains(".accessibilityLabel(l10n.t(OrbitL10n.Sessions.listShareSession))"))
        XCTAssertTrue(mac.contains("sessionMenu(session)"), "⋯ beside Share")
        XCTAssertTrue(mac.contains("HStack(spacing: 14)"), "web's 14pt gap between ⋯ and Share")
        XCTAssertTrue(mac.contains(".frame(width: 30, height: 30)"), "web's 30×30 Share button")
        let band = try slice(console, from: "private func transcriptAndBand(", to: "private func composerBand(")
        // 1568b7dc87: the header is the transcript's top inset, its fade's room under it.
        XCTAssertTrue(band.contains(".safeAreaInset(edge: .top, spacing: 0) {\n                        macHeader.padding(.bottom, Self.headerFade)"),
                      "the console draws its header over the transcript")
        XCTAssertFalse(body.contains("ToolbarItem(placement: .primaryAction)"),
                       "no session action is left in the Mac's window toolbar")

        let phone = try slice(body, from: "ToolbarItem(placement: .topBarTrailing) {",
                              to: ".sessionRenameAlert(")
        XCTAssertEqual(try branches(of: "ToolbarItem(placement: .topBarTrailing) {", in: console), ["os(iOS)"])
        XCTAssertTrue(phone.contains("if let session = appModel.session(id: sessionID)"))
        XCTAssertTrue(phone.contains("sessionMenu(session)"))
        let menu = try slice(console, from: "private func sessionMenu(", to: "\n    }")
        XCTAssertEqual(try branches(of: "private func sessionMenu(", in: console), [],
                       "the phone's nav bar and the Mac's header open the one menu")
        XCTAssertTrue(menu.contains("OrbitMenu("))
        XCTAssertTrue(menu.contains("showShare = true"))
        XCTAssertEqual(try branches(of: "OrbitMenuAction(l10n.t(OrbitL10n.Settings.shareMenuAction)",
                                    in: console), ["os(iOS)"],
                       "the phone's menu holds Share…; on the Mac it is the button beside the menu")
        XCTAssertTrue(menu.contains(".accessibilityLabel(l10n.t(OrbitL10n.Sessions.transcriptSessionActions))"))

        // One sheet, presented on both platforms by whichever button set the flag, and it is the
        // ShareSheet: nothing else is presented between the flag's sheet and the ShareSheet it builds.
        XCTAssertEqual(try branches(of: ".sheet(isPresented: $showShare)", in: console), [])
        let presented = try slice(body, from: ".sheet(isPresented: $showShare)",
                                  to: "ShareSheet(kind: .session, rootID: sessionID, baseURL: baseURL, tokenStore: appModel.tokenStore,")
        XCTAssertEqual(presented.components(separatedBy: ".sheet(").count, 2, "one sheet, the flag's own")
        XCTAssertFalse(presented.contains("#"), "the sheet's content isn't gated either")
        XCTAssertEqual(console.components(separatedBy: "ShareSheet(").count, 2, "one place builds the sheet")
    }

    func testTheMacSessionHeaderIconsMatchWebGeometry() throws {
        let icons = code(try appSource("Views/SessionHeaderIcons.swift"))
        XCTAssertTrue(icons.contains("struct SessionHeaderMoreIcon: View"))
        XCTAssertTrue(icons.contains("struct SessionHeaderShareIcon: View"))
        XCTAssertTrue(icons.contains("var size: CGFloat = 18"), "18pt glyphs matching web's font-size: 18px")
        XCTAssertTrue(icons.contains("1.45 * s"), "more dots match HeaderMoreIcon r=1.45")
        XCTAssertTrue(icons.contains("1.35 * (size / 16)"), "share stroke matches HeaderShareIcon strokeWidth=1.35")
        XCTAssertTrue(icons.contains("p(2, 8.5)") && icons.contains("p(14, 8.5)"), "open bottom tray matching HeaderShareIcon")

        let console = code(try appSource("Views/Console/ConsoleView.swift"))
        let menuLabel = try slice(console, from: "} label: { isOpen in\n            #if os(iOS)\n            Image(systemName: \"ellipsis\")",
                                  to: ".menuOrder(.fixed)")
        XCTAssertTrue(menuLabel.contains("SessionHeaderMoreIcon()"))
        XCTAssertTrue(menuLabel.contains(".frame(width: 30, height: 30)"))
        XCTAssertEqual(try branches(of: "SessionHeaderMoreIcon()", in: console), ["!os(iOS)"],
                       "macOS uses the web vector ⋯ while iOS keeps SF Symbol ellipsis")
    }

    func testTheMacChatHeaderDrawsItsButtonsInTheSessionHeadersHand() throws {
        let views = code(try appSource("Views/WikiChatViews.swift"))
        let icon = try slice(views, from: "private struct WikiChatHeadIcon: View {", to: "\n}")
        XCTAssertEqual(try branches(of: "SessionHeaderLineIcon(glyph: line)", in: views), ["os(macOS)"],
                       "the Mac's header draws the vectors; an iPad keeps its system symbols")
        XCTAssertTrue(icon.contains("private static let side: CGFloat = 30"))
        XCTAssertTrue(icon.contains("private static let ink = WikiChatInk.text1"))
        // A symbol with no vector would draw nothing on the Mac: every one a column's header names has its own.
        let glyphs = code(try appSource("Views/SessionHeaderIcons.swift"))
        for symbol in ["plus", "arrow.right", "xmark"] {
            XCTAssertTrue(views.contains("headButton(\"\(symbol)\""), symbol)
            XCTAssertTrue(glyphs.contains("= \"\(symbol)\""), symbol)
        }
    }

    func testTheIOSSessionMenuKeepsTrashAndPermanentDeletionSeparate() throws {
        let console = code(try appSource("Views/Console/ConsoleView.swift"))
        // The menu's own items, up to the confirmation that hangs off it (iOS 26 anchors that panel
        // to the view it is declared on, so the ⋯ carries it): the list below is what the menu
        // offers, and the confirmation is read on its own further down.
        let menu = try slice(console, from: "private func sessionMenu(", to: ".orbitConfirmation(")
        let trash = try slice(menu, from: "if session.effectiveLifecycleState == .trash {", to: "} else {")
        XCTAssertTrue(trash.contains("appModel.moveSessionToOpen(session.id)"))
        XCTAssertTrue(trash.contains("canRestore"))
        XCTAssertTrue(trash.contains("confirmPurge = true"))
        for action in ["showShare = true", "appModel.deleteSession(", "appModel.completeSession("] {
            XCTAssertFalse(trash.contains(action), "Trash cannot offer \(action)")
        }
        XCTAssertFalse(menu.contains("appModel.purgeSession("), "the menu only requests confirmation")
        let confirmation = try slice(console, from: ".orbitConfirmation(l10n.t(OrbitL10n.Sessions.listDeletePermanentlyTitle)",
                                     to: "} message: {")
        XCTAssertTrue(confirmation.contains("appModel.purgeSession(sessionID)"))
        XCTAssertTrue(confirmation.contains("role: .destructive"))
        XCTAssertEqual(console.components(separatedBy: "appModel.purgeSession(").count - 1, 1,
                       "permanent deletion has no path outside its confirmation")
    }

    func testTheIOSSessionMenuUsesSessionCapabilitiesAndPreservesConversationNavigation() throws {
        let console = code(try appSource("Views/Console/ConsoleView.swift"))
        let menu = try slice(console, from: "private func sessionMenu(", to: "\n    }")
        let complete = try slice(menu, from: "OrbitMenuAction(l10n.t(OrbitL10n.Macos.completeSession)", to: "appModel.completeSession(session.id)")
        XCTAssertTrue(complete.contains("disabled: session.capabilities?.canComplete == false"), "Complete follows the server's capability")
        XCTAssertTrue(menu.contains("appModel.deleteSession(session.id)"), "Delete remains a soft delete")
        // A wide shell opens that task over the conversation instead of switching sections
        // (owner decision 2026-11-12); the phone's push is unchanged.
        XCTAssertTrue(menu.contains("openFromConversation(.task(taskID), overConsole: opensPagesOverConsole,"))
        XCTAssertTrue(menu.contains("overPage: opensTasksOverPage)"))
        XCTAssertTrue(menu.contains("openProjectFromConversation(projectID, overConsole: opensPagesOverConsole)"))
        XCTAssertFalse(menu.contains("appModel.route("), "opening related work must retain the phone's way back")
        XCTAssertFalse(menu.contains("setStatus("), "filing a session must not declare its task done")
    }

    func testTheIOSSessionMenuCopiesTheSignedInLinkWithoutPublishing() throws {
        let console = code(try appSource("Views/Console/ConsoleView.swift"))
        let menu = try slice(console, from: "private func sessionMenu(", to: "\n    }")
        let copy = try slice(menu, from: "if let url = appModel.sessionWebURL(session.id) {",
                             to: "appModel.showToast(l10n.t(OrbitL10n.Settings.sharedLinksLinkCopied))")
        XCTAssertTrue(copy.contains("OrbitMenuAction(l10n.t(OrbitL10n.Settings.sharedLinksCopyLinkTitle),"))
        XCTAssertTrue(copy.contains("PlatformPasteboard.copyString(url.absoluteString)"))
        XCTAssertFalse(copy.contains("showShare = true"))
        XCTAssertFalse(menu.contains("ShareLink("))
        XCTAssertFalse(menu.contains("putShareLink("), "only the Share panel may publish a link")
        let model = code(try appSource("AppModel.swift"))
        let address = try slice(model, from: "func sessionWebURL(", to: "\n    }")
        XCTAssertTrue(address.contains("appendingPathComponent(\"sessions\")"))
        XCTAssertTrue(address.contains("PublicID.toPublic("))
    }

    func testTheIOSSessionMoveUsesTheNestedWorkspaceRelationFromCurrentAPIs() throws {
        let console = code(try appSource("Views/Console/ConsoleView.swift"))
        let workspace = try slice(console, from: "private func sessionWorkspace(", to: "\n    }")
        XCTAssertTrue(workspace.contains("session.agent?.id ?? session.agentId"),
                      "current list/detail payloads send agent.id without a flat agentId")
        XCTAssertEqual(console.components(separatedBy: "($0.agent?.id ?? $0.agentId)").count - 1, 2,
                       "both the cached and fetched folder counts use the same nested relation")
        XCTAssertFalse(console.contains("$0.agentId =="), "a flat-only filter silently loses current API rows")
    }

    /// The iOS session list offers Share on each row too: swiped left, just inside Delete, and as
    /// Share… in the long-press menu (docs/session-folders-move-design.md §2). It opens the session
    /// page's panel from a sheet the list holds, as it holds the tag picker's; the row only hands its
    /// session over. iOS only — the Mac's rows have none — and never in Trash, whose sessions can't
    /// be shared (docs/share-links-design.md §3).
    func testTheIOSSessionListSharesARowFromItsSwipeAndItsMenu() throws {
        let actions = code(try appSource("Views/SessionRowActions.swift"))

        // One action, compiled for iOS alone, and none in Trash.
        let share = try slice(actions, from: "private var shareAction: RowSwipeAction? {", to: "\n    }")
        let made = "RowSwipeAction(title: l10n.t(OrbitL10n.Sessions.listShare), systemImage: \"square.and.arrow.up\", tint: .blue, perform: onShare)"
        XCTAssertTrue(share.contains(made), "blue, square.and.arrow.up, running what the list handed over")
        XCTAssertEqual(try branches(of: made, in: actions), ["os(iOS)"], "the Mac's rows have no Share")
        XCTAssertTrue(share.contains("guard !isTrash, let onShare else { return nil }"),
                      "a trashed session can't be shared")
        XCTAssertEqual(actions.components(separatedBy: "RowSwipeAction(title: l10n.t(OrbitL10n.Sessions.listShare)").count - 1, 1,
                       "the swipe and the menu draw the same one")

        // Swiped left it sits inside Delete and Move: a side lists its actions from the screen edge
        // inward, so Delete stays outermost, and the trailing side has no full swipe. The circles and
        // the system's buttons draw the same list. (`SessionMoveWiringTests` holds the whole order.)
        let trailing = try slice(actions, from: "private var trailingActions: [RowSwipeAction] {", to: "\n    }")
        XCTAssertTrue(trailing.contains("[deleteAction] + [moveAction, shareAction].compactMap { $0 }"),
                      "Delete first and alone where there's no Share")
        XCTAssertTrue(actions.contains("trailing: trailingActions"))
        let shell = code(try appSource("Views/SessionListRow.swift"))
        let system = try slice(shell, from: ".swipeActions(edge: .trailing, allowsFullSwipe: false) {", to: "}")
        XCTAssertTrue(system.contains("ForEach(trailing) { $0.menuItem }"))

        // The long-press menu has it too, as Share…, only where the swipe has it.
        let menu = try slice(actions, from: "@ViewBuilder private var menu: some View {", to: "\n    }")
        let item = try slice(menu, from: "if let shareAction {", to: "Divider()")
        XCTAssertTrue(item.contains("Button(action: shareAction.perform)"))
        XCTAssertTrue(item.contains("Label(l10n.t(OrbitL10n.Sessions.listShareEllipsis), systemImage: shareAction.systemImage)"))

        // The list holds the sheet, iOS only like the action, and builds the session page's panel for
        // the row it was handed. The list's rows (the Mac's too, which draws the same rows) hand one
        // over, but only iOS's row actions ever call it.
        let agents = code(try appSource("Views/AgentsView.swift"))
        XCTAssertEqual(try branches(of: ".sheet(item: $sharingSession)", in: agents), ["os(iOS)"])
        let presented = try slice(agents, from: ".sheet(item: $sharingSession)",
                                  to: "ShareSheet(kind: .session, rootID: s.id, baseURL: baseURL, tokenStore: app.tokenStore,")
        XCTAssertEqual(presented.components(separatedBy: ".sheet(").count, 2, "one sheet, the list's own")
        XCTAssertEqual(agents.components(separatedBy: "onShare: { sharingSession = $0 }").count - 1, 3,
                       "the list's entries, the Mac's open folders and its tag groups hand their session over")
        XCTAssertEqual(agents.components(separatedBy: "onShare:").count - 1, 3, "and nothing else does")
    }
}
