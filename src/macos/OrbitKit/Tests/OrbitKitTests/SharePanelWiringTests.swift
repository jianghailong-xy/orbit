import Foundation
import XCTest

/// One Share panel for a session, a task and a project, on iOS and macOS alike, and the ⋯ menus that
/// open it (docs/share-links-design.md §8, docs/mocks/share-links/07-mobile ② ③). What the panel says
/// and sends is `SharePanel`, tested in OrbitKit; these checks read the app's source for what only
/// the views decide: that all three roots open the same view, that it draws the panel's sections in
/// the contract's order and none of its own words, that turning a link off goes through the
/// question, and that each menu offers Copy Link, Share… and Copy as Markdown.
///
/// SwiftUI doesn't exist on Linux, so nothing here compiles the views. Each check reads the part of
/// the source it is about; `#if` branches are read the way `ShareEntriesWiringTests` reads them.
final class SharePanelWiringTests: XCTestCase {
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

    private func slice(_ text: String, from start: String, to end: String,
                       file: StaticString = #filePath, line: UInt = #line) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`", file: file, line: line)
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex),
                                  "no `\(end)` after `\(start)`", file: file, line: line)
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    /// The text without its comment lines, which are free to talk about what the code must not do.
    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    /// The conditional-compilation branches `needle` sits in, outermost first. Empty means every
    /// platform compiles it.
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

    /// Where each of `needles` first appears in `text`, failing on one that does not.
    private func positions(_ needles: [String], in text: String,
                           file: StaticString = #filePath, line: UInt = #line) throws -> [String.Index] {
        try needles.map { try XCTUnwrap(text.range(of: $0), "no `\($0)`", file: file, line: line).lowerBound }
    }

    private static let appFiles = ["Views/Console/ConsoleView.swift", "Views/TasksView.swift",
                                   "Views/ProjectsView.swift", "Views/AgentsView.swift", "Views/WikiScreens.swift",
                                   "Views/ShareSheet.swift"]

    // MARK: one panel

    func testTheSessionTheTaskAndTheProjectOpenTheSamePanel() throws {
        // Where each is built, the sheet that presents it, and the platforms that compile that sheet.
        // A session's opens from its page on both, and from the session list's rows on iOS alone
        // (`ShareEntriesWiringTests` holds the rows to that).
        let opened: [(String, String, String, [String])] = [
            ("Views/Console/ConsoleView.swift", ".sheet(isPresented: $showShare)",
             "ShareSheet(kind: .session, rootID: sessionID, baseURL: baseURL, tokenStore: appModel.tokenStore,", []),
            ("Views/AgentsView.swift", ".sheet(item: $sharingSession)",
             "ShareSheet(kind: .session, rootID: s.id, baseURL: baseURL, tokenStore: app.tokenStore,", ["os(iOS)"]),
            ("Views/TasksView.swift", ".sheet(isPresented: $sharing)",
             "ShareSheet(kind: .task, rootID: taskID, baseURL: baseURL, tokenStore: model.tokenStore)", []),
            ("Views/ProjectsView.swift", ".sheet(isPresented: $sharing)",
             "ShareSheet(kind: .project, rootID: projectID, baseURL: baseURL, tokenStore: model.tokenStore)", []),
            // A wiki's opens from its home's bar (share-links §10).
            ("Views/WikiScreens.swift", ".sheet(isPresented: $sharing)",
             "ShareSheet(kind: .wiki, rootID: space.id, baseURL: baseURL, tokenStore: model.tokenStore)", []),
        ]
        var built = 0
        for file in Self.appFiles {
            built += code(try appSource(file)).components(separatedBy: "ShareSheet(").count - 1
        }
        XCTAssertEqual(built, opened.count, "one panel, built once per place that opens it and nowhere else")
        for (file, presenter, sheet, platforms) in opened {
            let view = code(try appSource(file))
            let presented = try slice(view, from: presenter, to: sheet)
            XCTAssertEqual(presented.components(separatedBy: ".sheet(").count, 2, "\(file): its own sheet")
            XCTAssertFalse(presented.contains("#"), "\(file): the sheet's content isn't gated")
            XCTAssertEqual(try branches(of: presenter, in: view), platforms,
                           "\(file): presented on \(platforms.isEmpty ? "iOS and macOS alike" : platforms.joined())")
        }
        // The two menus keep saying what the panel did, from what it hands back.
        for file in ["Views/TasksView.swift", "Views/ProjectsView.swift"] {
            let view = code(try appSource(file))
            let handed = try slice(view, from: ".sheet(isPresented: $sharing)", to: "shareRead = $0")
            XCTAssertTrue(handed.contains("ShareSheet(kind:"), "\(file) keeps the menu's status in step with the panel")
        }
    }

    func testThePanelIsOneViewOnBothPlatformsAndOnlyItsChromeDiffers() throws {
        let sheet = code(try appSource("Views/ShareSheet.swift"))
        for part in ["struct ShareSheet: View", "private var accessSection: some View",
                     "private func linkSection(_ url: URL) -> some View", "private var includesSection: some View",
                     "private var updatesSection: some View", ".orbitConfirmation(l10n.t(OrbitL10n.Settings.sharedLinksTurnOffTitle)",
                     "api.shareLink(kind, rootID)", "api.putShareLink(kind, rootID, request)",
                     "api.turnOffShareLink(kind, rootID)"] {
            XCTAssertEqual(try branches(of: part, in: sheet), [], "`\(part)` is on both platforms")
        }
        XCTAssertEqual(try branches(of: ".frame(minWidth: 460, minHeight: 560)", in: sheet), ["os(macOS)"],
                       "the Mac sheet only gets a size")
    }

    // MARK: the panel's sections

    func testThePanelDrawsTheContractsSectionsTopToBottom() throws {
        let sheet = code(try appSource("Views/ShareSheet.swift"))
        let ready = try slice(sheet, from: "case .ready:", to: "if let errorText {")
        let order = try positions(["accessSection", "linkSection(url)", "includesSection", "updatesSection"], in: ready)
        XCTAssertEqual(order, order.sorted(), "Access → the link → Includes → Live and Expires")
        XCTAssertTrue(ready.contains("if let url = panel.publicURL(base: baseURL) {"),
                      "only a public link has a link, layers and an expiry to show")

        let access = try slice(sheet, from: "private var accessSection: some View", to: "private func linkSection(")
        for piece in ["Picker(selection: Binding(get: { panel.access }, set: { choose($0) }))",
                      "ForEach(SharePanel.Access.allCases)", "Text(access.label(l10n: l10n)).tag(access)",
                      "Label(l10n.t(OrbitL10n.Settings.shareAccess),", "Text(panel.accessDetail(l10n: l10n))"] {
            XCTAssertTrue(access.contains(piece), "Access: \(piece)")
        }

        let link = try slice(sheet, from: "private func linkSection(", to: "private var includesSection")
        let presses = try positions(["Text(url.absoluteString)",
                                     "Label(copied ? l10n.t(OrbitL10n.Settings.shareCopied) : l10n.t(OrbitL10n.Settings.sharedLinksCopyLinkTitle)",
                                     "ShareLink(item: url)", "Label(l10n.t(OrbitL10n.Settings.sharedLinksShareLinkTitle)"], in: link)
        XCTAssertEqual(presses, presses.sorted(), "the link, then Copy Link, then Share Link…")
        XCTAssertTrue(link.contains("PlatformPasteboard.copyString(url.absoluteString)"))

        let includes = try slice(sheet, from: "private var includesSection: some View", to: "private var updatesSection")
        for piece in ["ForEach(panel.layers(l10n: l10n))", "Toggle(isOn: Binding(get: { row.isOn }, set: { on in toggle(row, on: on) }))",
                      "Text(row.name)", "Text(row.detail)", "if let count = row.count {", "Text(count)",
                      ".foregroundStyle(row.warns ? Color.orange : Color.secondary)",
                      ".padding(.leading, row.isNested ? 16 : 0)", ".disabled(!row.isEditable || busy)",
                      "Text(l10n.t(OrbitL10n.Settings.shareIncludes))"] {
            XCTAssertTrue(includes.contains(piece), "Includes: \(piece)")
        }

        let updates = try slice(sheet, from: "private var updatesSection: some View", to: "private func choose(")
        let rows = try positions(["Text(l10n.t(OrbitL10n.Settings.shareUpdates))", "Text(l10n.t(OrbitL10n.Settings.shareLiveLine))",
                                  "Picker(l10n.t(OrbitL10n.Settings.shareExpires), selection: Binding(get: { panel.expirySelection },",
                                  "if let hint = panel.expiryHint(l10n: l10n) { Text(hint) }",
                                  "if let views = panel.viewsLine(now: Date(), l10n: l10n) { Text(views) }"], in: updates)
        XCTAssertEqual(rows, rows.sorted(), "Live, Expires, then how long it has left and how often it was opened")
        XCTAssertTrue(updates.contains("ForEach(panel.expiryOptions(l10n: l10n))"))
        XCTAssertTrue(sheet.contains(".navigationTitle(panel.title(l10n: l10n))"))
    }

    func testTurningTheLinkOffGoesThroughTheQuestion() throws {
        let sheet = code(try appSource("Views/ShareSheet.swift"))
        let choose = try slice(sheet, from: "private func choose(_ access: SharePanel.Access) {", to: "\n    }")
        XCTAssertTrue(choose.contains("case .confirmTurnOff: confirmingTurnOff = true"),
                      "choosing Only you asks; it does not turn the link off")
        XCTAssertFalse(choose.contains("turnOff()"))
        XCTAssertEqual(sheet.components(separatedBy: "await turnOff()").count - 1, 1, "one way to turn it off")
        let question = try slice(sheet, from: ".orbitConfirmation(l10n.t(OrbitL10n.Settings.sharedLinksTurnOffTitle)",
                                 to: "Text(l10n.t(OrbitL10n.Settings.sharedLinksTurnOffDetail))")
        XCTAssertTrue(question.contains("Button(l10n.t(OrbitL10n.Settings.sharedLinksTurnOff), role: .destructive) { Task { await turnOff() } }"),
                      "and that way is the question's yes")
        XCTAssertTrue(question.contains("Button(l10n.t(OrbitL10n.Common.cancel), role: .cancel) {}"))
        let turnOff = try slice(sheet, from: "private func turnOff() async {", to: "\n    }")
        XCTAssertTrue(turnOff.contains("try await api.turnOffShareLink(kind, rootID)"))
    }

    /// Every word the panel shows comes from `SharePanelCopy` or `SharePanel`, which
    /// `SharePanelCopyParityTests` holds to the web's. A literal typed into the view would be a word
    /// nothing checks.
    func testThePanelSaysNoWordsOfItsOwn() throws {
        let sheet = code(try appSource("Views/ShareSheet.swift"))
        for literal in ["Text(\"", "Button(\"", "Label(\"", "Picker(\"", "Toggle(\"", ".navigationTitle(\"",
                        ".orbitConfirmation(\"", ".confirmationDialog(\""] {
            XCTAssertFalse(sheet.contains(literal), "ShareSheet spells a word itself: \(literal)…")
        }
    }

    // MARK: the ⋯ menus

    func testTheProjectMenuOffersCopyLinkShareAndCopyAsMarkdown() throws {
        let view = code(try appSource("Views/ProjectsView.swift"))
        let menu = try slice(view, from: "private func menu(", to: "} label: {")
        let order = try positions(["OrbitMenuAction(SharePanelCopy.copyLink,", "OrbitMenuAction(SharePanelCopy.share,",
                                   "OrbitMenuAction(SharePanelCopy.copyAsMarkdown,",
                                   "OrbitMenuAction(ProjectPage.MenuAction.done.label",
                                   "OrbitMenuAction(ProjectPage.MenuAction.delete.label"], in: menu)
        XCTAssertEqual(order, order.sorted(),
                       "Copy Link / Share… / Copy as Markdown, then the project's own Record… and Delete (web's ProjectShareControls)")
        try assertShareAndMarkdown(in: menu, markdown: "ShareMarkdown.project(document, link: url.absoluteString,",
                                   file: "Views/ProjectsView.swift")
        XCTAssertTrue(view.contains("shareRead = await readShareLink()"), "the status is read when the page opens")
        XCTAssertTrue(view.contains(".shareLink(.project, projectID)"))
        XCTAssertFalse(menu.contains("#if"), "one menu for both apps")
    }

    func testTheTaskMenuOffersCopyLinkShareCopyAsMarkdownAndDelete() throws {
        let view = code(try appSource("Views/TasksView.swift"))
        let menu = try slice(view, from: "private func taskActionsMenu(_ task: TaskItem, icon: String) -> some View {",
                             to: "} label: {")
        let words = Words.localized
        let order = try positions(["OrbitMenuAction(\(words.copyLink),", "OrbitMenuAction(\(words.share),",
                                   "OrbitMenuAction(\(words.copyAsMarkdown),",
                                   "OrbitMenuAction(l10n.t(OrbitL10n.Projects.taskDeleteAction)"], in: menu)
        XCTAssertEqual(order, order.sorted(), "Copy Link / Share… / Copy as Markdown / Delete task")
        let copyLink = try slice(menu, from: "if let url = model.taskWebURL(taskID) {",
                                 to: "model.showToast(\(words.linkCopied))")
        XCTAssertTrue(copyLink.contains("OrbitMenuAction(\(words.copyLink),"))
        XCTAssertTrue(copyLink.contains("PlatformPasteboard.copyString(url.absoluteString)"),
                      "Copy Link puts the task's signed-in address on the pasteboard")
        try assertShareAndMarkdown(in: menu, markdown: "ShareMarkdown.task(task, link: url.absoluteString, l10n: l10n)",
                                   file: "Views/TasksView.swift", words: words)
        XCTAssertTrue(view.contains(".shareLink(.task, taskID)"), "the status is read when the task opens")
        XCTAssertFalse(menu.contains("#if"), "one menu for both apps")
        XCTAssertEqual(try branches(of: "private func taskActionsMenu(_ task: TaskItem, icon: String) -> some View {", in: view),
                       [], "iOS and macOS show the same menu")
        XCTAssertTrue(view.contains("ToolbarItem(placement: .primaryAction) {\n                    taskActionsMenu(task, icon: \"ellipsis.circle\")"),
                      "the window toolbar's ⋯ is that menu")
        let panelBar = try slice(view, from: "private func panelTopBar(_ task: TaskItem) -> some View {", to: ".help(l10n.t(OrbitL10n.Sessions.listMoreActions))")
        XCTAssertTrue(panelBar.contains("taskActionsMenu(task, icon: \"ellipsis\")"), "the Mac Tasks panel's ⋮ is that menu")
    }

    /// Share… opens the panel and says under itself whether a link is open; Copy as Markdown copies
    /// the page's Markdown; each copy says so in the web's words. Neither link goes to the system
    /// share sheet from here: that is the panel's Share Link….
    /// The words are SharePanelCopy's English (`SharePanelCopy.x`) or, on a page drawn in the reader's
    /// language, the same catalog keys read through `l10n` (`Words.localized`).
    private struct Words {
        var copyLink = "SharePanelCopy.copyLink", share = "SharePanelCopy.share"
        var copyAsMarkdown = "SharePanelCopy.copyAsMarkdown"
        var linkCopied = "SharePanelCopy.linkCopied", markdownCopied = "SharePanelCopy.markdownCopied"
        static let english = Words()
        static let localized = Words(copyLink: "l10n.t(OrbitL10n.Settings.sharedLinksCopyLinkTitle)",
                                     share: "l10n.t(OrbitL10n.Settings.shareMenuAction)",
                                     copyAsMarkdown: "l10n.t(OrbitL10n.Settings.shareCopyAsMarkdown)",
                                     linkCopied: "l10n.t(OrbitL10n.Settings.sharedLinksLinkCopied)",
                                     markdownCopied: "l10n.t(OrbitL10n.Settings.shareMarkdownCopied)")
    }

    private func assertShareAndMarkdown(in menu: String, markdown: String, file: String, words: Words = .english,
                                        line: UInt = #line) throws {
        XCTAssertTrue(menu.contains("let shareStatus = SharePanel.menuStatus(shareRead)"),
                      "\(file): Share… says whether a public link is open", line: line)
        let share = try slice(menu, from: "OrbitMenuAction(\(words.share),", to: "OrbitMenuAction(\(words.copyAsMarkdown),")
        XCTAssertTrue(share.contains("sharing = true"), "\(file): Share… opens the share panel", line: line)
        XCTAssertTrue(share.contains("shareStatus"), "\(file): Share… carries the open-link status", line: line)
        XCTAssertTrue(menu.contains("PlatformPasteboard.copyString(\(markdown)"), "\(file): Copy as Markdown", line: line)
        XCTAssertTrue(menu.contains("model.showToast(\(words.linkCopied))"), file, line: line)
        XCTAssertTrue(menu.contains("model.showToast(\(words.markdownCopied))"), file, line: line)
        XCTAssertFalse(menu.contains("ShareLink("), "\(file): the menu hands nothing to the share sheet", line: line)
    }
}
