import Foundation
import XCTest
@testable import OrbitKit

/// The Drive chat's SwiftUI wiring (board docs/mocks/drive-chat/02-native), held on Linux, where OrbitApp does not
/// compile: OrbitApp's sources read as text, as `WikiChatWiringTests` reads the Wiki chat's. What it holds is where
/// each piece is hung and what it is handed — the rules are `DriveChatLogic`'s, tested beside this.
///
/// Every check is a failure, never an `XCTSkip`, when the file or the line it reads goes missing.
final class DriveChatWiringTests: XCTestCase {

    private static let app = "src/macos/OrbitApp/Sources/OrbitApp/"

    private struct Missing: Error, CustomStringConvertible {
        let file: String
        var description: String { "\(file) was not found above this test file." }
    }

    private func source(_ file: String) throws -> String {
        var dir = URL(fileURLWithPath: #filePath).deletingLastPathComponent()
        for _ in 0..<12 {
            let candidate = dir.appendingPathComponent(Self.app + file)
            if FileManager.default.fileExists(atPath: candidate.path) { return try String(contentsOf: candidate, encoding: .utf8) }
            dir = dir.deletingLastPathComponent()
        }
        throw Missing(file: Self.app + file)
    }

    /// A source without its comment lines.
    private func code(_ text: String) -> String {
        text.split(separator: "\n", omittingEmptySubsequences: false)
            .filter { !$0.trimmingCharacters(in: .whitespaces).hasPrefix("//") }
            .joined(separator: "\n")
    }

    private func slice(_ text: String, from start: String, to end: String) throws -> String {
        let lower = try XCTUnwrap(text.range(of: start), "no `\(start)`")
        let upper = try XCTUnwrap(text.range(of: end, range: lower.upperBound..<text.endIndex), "no `\(end)` after `\(start)`")
        return String(text[lower.lowerBound..<upper.upperBound])
    }

    private func assertOrder(_ text: String, _ literals: [String], _ what: String, line: UInt = #line) {
        let positions = literals.map { text.range(of: $0)?.lowerBound }
        XCTAssertFalse(positions.contains(nil), "\(what): lost \(literals.filter { text.range(of: $0) == nil })", line: line)
        let found = positions.compactMap { $0 }
        XCTAssertEqual(found, found.sorted(), "\(what) is no longer in the order \(literals)", line: line)
    }

    // MARK: one chat, the Wiki's, docked on Drive

    /// The Drive chat is the Wiki chat's model with another origin, not a copy: its own instance on the app model,
    /// read again when Drive changes, and streaming while its panel shows.
    func testTheDriveChatIsTheWikiChatsModelDockedOnDrive() throws {
        let model = code(try source("AppModel.swift"))
        XCTAssertTrue(model.contains("driveChat = WikiChatModel(baseURL: url, tokenStore: tokenStore, origin: .drive)"))
        let drive = try slice(model, from: "whenSeen(\"drive\") {", to: "case .wiki:")
        XCTAssertTrue(drive.contains("$0.driveChat?.nudge()"), "a Drive write reads the cards and the marks again")
        XCTAssertTrue(model.contains(": selectedSection == .drive ? driveChat?.focusedSessionID : nil)"),
                      "the panel's chat streams while it shows on Drive")
        let chat = code(try source("WikiChatModel.swift"))
        // Its words, its reads and its make go by origin.
        XCTAssertTrue(chat.contains("case .drive:\n            return Copy(history: DriveChatCopy.history"))
        XCTAssertTrue(chat.contains("if origin == .drive { return await loadDrive() }"))
        XCTAssertTrue(chat.contains("if origin == .drive { return await loadDriveCards(chat: sessionID) }"))
        assertOrder(chat, ["if origin == .drive {", "DriveChatLogic.createRequest(first, context: driveContext,",
                           "let answer = try await api.createDriveChat(request)"], "a new Drive chat is made by /drive/chats")
        XCTAssertTrue(chat.contains("origin == .drive ? DriveChatLogic.toOpen(chats) : WikiChatLogic.toOpen(chats)"))
    }

    // MARK: where the panel is (frames 1-4, 5-8)

    /// The Mac: the third column, in place of the inspector. iPad at a regular width: Drive the page and the chat the
    /// Wiki's card, as wide as the Wiki's, its own column on the drive's right, opened and folded by the Agents button in
    /// the page's toolbar, as on the web (board drive-chat 03 ②). iPhone and a compact iPad: the two-height sheet the round button opens.
    func testTheThirdColumnOnMacTheDockedCardOnIPadAndASheetOnIPhone() throws {
        let main = code(try source("Views/MainView.swift"))
        let detail = try slice(main, from: "struct SectionDetail: View {", to: "case .scheduled:")
        assertOrder(detail, ["case .drive:", "#if os(macOS)", "DriveChatColumn()", "#else",
                             "if DriveChatDock.docked(model) {", "DriveChatDockedColumn()", "} else {", "DriveStack()"],
                    "the Mac's column; the iPad's docked chat, or the drive alone")
        let content = try slice(main, from: "struct SectionContent: View {", to: "struct SectionDetail: View {")
        let driveContent = try slice(content, from: "case .drive:", to: "case .scheduled:")
        XCTAssertTrue(driveContent.contains("DriveStack()"), "docked, the iPad's drive is the middle column")
        let split = try slice(main, from: "if model.selectedSection == .drive && !DriveChatDock.docked(model) {", to: "#else")
        assertOrder(split, ["get: { columnVisibility == .all ? .all : .detailOnly },",
                            "iPadSidebarColumn", "} detail: {", "iPadDetailColumn",
                            "} else if model.selectedSection == .drive {", "} content: {",
                            ".navigationSplitViewColumnWidth(min: 320, ideal: driveColumnWidth, max: driveColumnWidth)",
                            ".navigationSplitViewStyle(.balanced)", "} else {",
                            ".navigationSplitViewColumnWidth(min: 320, ideal: iPadChatCardListWidth ?? 420,"],
                    "folded, the iPad's Drive has no middle column; docked, its tiled column leaves the Wiki card's width")
        let width = try slice(main, from: "private var driveColumnWidth: CGFloat {", to: "private var iPadDetailColumn")
        assertOrder(width, ["let card = CGFloat(WikiChatLogic.Column.ideal(Double(windowWidth))) + 16",
                            "return max(320, windowWidth - sidebar - card - 1)"], "the docked card as wide as the Wiki's")
        let shell = code(try source("Views/CompactShell.swift"))
        let drive = try slice(shell, from: "case .drive:", to: "case .scheduled:")
        XCTAssertTrue(drive.contains(".driveChatSheetHost()"), "the iPhone's Drive stack hosts the sheet")

        let views = code(try source("Views/DriveChatViews.swift"))
        let column = try slice(views, from: "struct DriveChatColumn: View {", to: "private func panel(")
        assertOrder(column, ["if shown && chat.presented {", "panel(chat)",
                             ".frame(maxWidth: .infinity, maxHeight: .infinity)",
                             ".driveChatLive(chat, sheet: false, shown: shown)"], "the Mac's column")
        let host = try slice(views, from: "private struct DriveChatPageHost: ViewModifier {", to: "struct DriveAgentsToolbarButton: View {")
        XCTAssertTrue(host.contains(".driveChatLive(chat, sheet: false, shown: shown)"), "the drive's stack keeps the chat live")
        let stack = try slice(views, from: "struct DriveStack: View {", to: "struct DriveChatDockedColumn: View {")
        assertOrder(stack, ["NavigationStack(path: Bindable(app).driveStack) {", ".modifier(DriveChatPageHost())"], "Drive's own stack")
        let docked = try slice(views, from: "struct DriveChatDockedColumn: View {", to: "private struct DriveChatPageHost")
        XCTAssertTrue(docked.contains("WikiChatSideCard(chat: chat, scope: DriveChatLogic.scope)"), "the Wiki's card")
        XCTAssertFalse(views.contains("DriveChatButton(chat: chat, compact: false)"), "the iPad's Drive has no round button")
        let agents = try slice(views, from: "struct DriveAgentsToolbarButton: View {", to: "#endif")
        assertOrder(agents, ["if let chat = app.driveChat, !chat.asSheet, DriveChatDock.shown(app) {",
                             "if chat.presented { chat.closeByOwner() } else { chat.openFromButton(spaceID: DriveChatLogic.scope) }",
                             ".badge(look.count)"], "the Agents button")
        let pages = code(try source("Views/DrivePhoneViews.swift"))
        XCTAssertEqual(pages.components(separatedBy: "DriveAgentsToolbarButton()").count - 1, 2,
                       "a folder's toolbar and a file's carry the Agents button")
        let panel = code(try source("Views/WikiChatViews.swift"))
        XCTAssertTrue(panel.contains("if chat.origin != .drive || chat.asSheet {\n                headButton(\"xmark\""),
                      "Drive's docked panel has no ✕")
        XCTAssertTrue(panel.contains("bare: drive,"), "Drive's composer is + and Send")
        let composer = code(try source("Views/ComposerView.swift"))
        let toolbar = try slice(composer, from: "private var toolbar: some View {", to: "private var fullControls: some View {")
        assertOrder(toolbar, ["addMenu", "if bare {", "Spacer(minLength: 8)", "} else {", "fullControls", "sendControls"],
                    "the bare toolbar")
        let sheet = try slice(views, from: "private struct DriveChatSheetHost: ViewModifier {", to: "extension View {")
        assertOrder(sheet, [".overlay(alignment: .bottomTrailing) {", "if shown && !chat.presented { DriveChatButton(chat: chat, compact: true) }",
                            ".sheet(isPresented: Binding(get: { chat.presented }, set: { if !$0 { chat.close() } })) {",
                            "WikiChatPanel(chat: chat, scope: DriveChatLogic.scope, compact: true,",
                            "expanded: detent == .large, onExpand: { detent = .large })",
                            ".presentationDetents([.medium, .large], selection: $detent)",
                            ".presentationBackgroundInteraction(.enabled(upThrough: .medium))",
                            ".driveChatLive(chat, sheet: true, shown: shown)"], "the iPhone's sheet")
    }

    /// Trash and Storage wear no chat and no button (frame 1 note 6), on every shell.
    func testTrashAndStorageHaveNoChat() throws {
        let views = code(try source("Views/DriveChatViews.swift"))
        XCTAssertTrue(views.contains("let shown = DriveChatLogic.shown(drive.place)"), "the Mac's sidebar place")
        XCTAssertEqual(views.components(separatedBy: "case .driveTrash?, .driveStorage?: return false").count - 1, 2,
                       "the iPad's docked panel and the iPhone's stack both leave Trash and Storage bare")
        XCTAssertTrue(DriveChatLogic.shown(.drive))
        XCTAssertFalse(DriveChatLogic.shown(.trash))
        XCTAssertFalse(DriveChatLogic.shown(.storage))
    }

    /// Open by default where it is a column, never as a sheet, and ✕ kept on this device per account until the
    /// button is pressed (frame 1 note 5).
    func testOpenByDefaultInAColumnAndXIsKeptPerAccount() throws {
        let views = code(try source("Views/DriveChatViews.swift"))
        let live = try slice(views, from: "private struct DriveChatLive: ViewModifier {", to: "private var followKey:")
        assertOrder(live, ["chat.signedIn(app.user?.id)", "await chat.load(spaceID: DriveChatLogic.scope)",
                           "chat.openByDefault(spaceID: DriveChatLogic.scope, settingsOnTop: !shown)",
                           ".onChange(of: sheet, initial: true) { _, sheet in", "chat.asSheet = sheet"], "the default opening")
        let chat = code(try source("WikiChatModel.swift"))
        XCTAssertTrue(chat.contains("if origin == .drive { return account.map { UserDefaults.standard.bool(forKey: DriveChatLogic.closedKey(account: $0)) } ?? false }"))
        XCTAssertTrue(chat.contains("if hidden { UserDefaults.standard.set(true, forKey: DriveChatLogic.closedKey(account: account)) }"))
        XCTAssertNotEqual(DriveChatLogic.closedKey(account: "a"), DriveChatLogic.closedKey(account: "b"))
    }

    // MARK: what a message carries (frames 1, 3, 6)

    /// The folder open and the file open (iPhone, iPad) or the Mac's selection follow the page; they are what the message
    /// carries beside the words, on a new chat and on every later message, and one grey line under the box says them
    /// (board drive-chat 03 ② ④: no chips).
    func testTheFolderAndTheFilesFollowThePageAndGoBesideTheWords() throws {
        let views = code(try source("Views/DriveChatViews.swift"))
        let follow = try slice(views, from: "private func follow() {", to: "extension View {")
        assertOrder(follow, ["chat.follow(spaceID: DriveChatLogic.scope,",
                             "page: .folder(folderId: page.folderID, label: page.folderName))",
                             "chat.files(page.fileIDs.isEmpty ? nil : WikiChatLogic.Files(ids: page.fileIDs, names: page.fileNames))"],
                    "what a message carries")
        XCTAssertTrue(views.contains("let rows = drive.rows.filter { drive.selection.contains($0.id) }"), "the Mac's selection")
        XCTAssertTrue(views.contains("if case .driveFile(let id)? = app.nav.path.last, let entry = drive.known[id] {"),
                      "the file page open elsewhere")
        let console = code(try source("ConsoleModel.swift"))
        XCTAssertTrue(console.contains("let driveContext = driveContext ?? (fromComposer ? wikiChat?.driveContext() : nil)"))
        let panel = code(try source("Views/WikiChatViews.swift"))
        XCTAssertFalse(panel.contains("filesChip"), "Drive's composer has no chips")
        let composer = try slice(panel, from: "struct WikiChatComposer: View {", to: "struct WikiChatNewComposer: View {")
        assertOrder(composer, ["let drive = chat.origin == .drive", "leadingAttachments: drive ||", "? nil : AnyView(WikiChatChips(chat: chat)),", "machinePicker: machinePill)",
                               "if drive, let scope = DriveChatLogic.scopeLine(chat.attachments) {",
                               ".accessibilityIdentifier(\"drive-chat-scope\")"], "the scope line under the session page's composer")
        XCTAssertTrue(panel.contains("if chat.origin != .drive {\n                headButton(\"arrow.right\""),
                      "Drive's head has no ↗")
    }

    // MARK: the cards and the marks (frames 2, 3, 5, 7, 8)

    /// A chat's change groups and questions hang after their turn in the session page's own transcript, drawn by
    /// the Drive cards.
    func testTheCardsAreDrawnInTheConversationAfterTheirTurn() throws {
        let panel = code(try source("Views/WikiChatViews.swift"))
        XCTAssertTrue(panel.contains(".environment(\\.transcriptChatCards, chat.origin == .drive ? driveCards : nil)"))
        XCTAssertTrue(panel.contains("render: { id in AnyView(DriveChatCardSlot(chat: chat, id: id)) })"))
        let transcript = code(try source("Views/Console/ConsoleView.swift"))
        XCTAssertTrue(transcript.contains("chatCards: chatCards?.cards ?? [])"))
        XCTAssertTrue(transcript.contains("if let chatCards { chatCards.render(card.id).orbitCardWidth() }"))
        let views = code(try source("Views/DriveChatViews.swift"))
        let slot = try slice(views, from: "struct DriveChatCardSlot: View {", to: "private struct DriveCardFrame")
        assertOrder(slot, ["case .changes(let group)?:", "DriveChangesCard(chat: chat, group: group)",
                           "case .question(let question)?:", "DriveReplaceCard(chat: chat, question: question)"], "the slot")
        // Undo and Apply on a change card, Keep both above Replace on a phone's overwrite card.
        XCTAssertTrue(views.contains("Task { await chat.press(group, apply: true) }"))
        XCTAssertTrue(views.contains("Task { await chat.press(group, apply: false) }"))
        let replace = try slice(views, from: "struct DriveReplaceCard: View {", to: "private func file(")
        assertOrder(replace, ["Task { await chat.answer(question, .keepBoth) }", "Task { await chat.answer(question, .replace) }",
                              "if stacked {", "VStack(spacing: 8) { keep; replace }"], "the overwrite card")
    }

    /// What a chat made, moved in or renamed carries its mark after the name, on a light green row, shown once (and
    /// cleared right away if opened) — on the iPhone's and iPad's folder page and in the Mac's table.
    func testTheListsCarryTheMarksUntilOpened() throws {
        let phone = code(try source("Views/DrivePhoneViews.swift"))
        assertOrder(phone, ["let mark = app.driveChat?.mark(entry.id)", "mark: mark, activity: path.flatMap(model.activity(atPath:)),", ".listRowBackground(mark != nil ? Color.driveMarkedRow : nil)"],
                    "the folder page's rows")
        XCTAssertTrue(phone.contains("if let mark { DriveMarkPill(mark: mark) }"))
        XCTAssertTrue(phone.contains("app.driveChat?.opened(entry.id)"))
        XCTAssertTrue(phone.contains("app.driveChat?.shown(in: markScope, keys: keys)"))
        XCTAssertTrue(phone.contains("app.driveChat?.commitShown(in: markScope)"))
        let mac = code(try source("Views/DriveViews.swift"))
        XCTAssertTrue(mac.contains("if let mark = app.driveChat?.mark(entry.id) { DriveMarkPill(mark: mark) }"))
        XCTAssertEqual(mac.components(separatedBy: ".modifier(MarkedCell(marked: marked(entry)))").count - 1, 6,
                       "every column of a marked row is green")
        XCTAssertTrue(mac.contains("if selection.count == 1, let id = selection.first { app.driveChat?.opened(id) }"))
        XCTAssertTrue(mac.contains("app.driveChat?.shown(in: markScope, keys: keys)"))
        XCTAssertTrue(mac.contains("app.driveChat?.commitShown(in: old ?? \"root\")"))
        XCTAssertTrue(mac.contains("app.driveChat?.commitShown(in: markScope)"))
    }

    /// On a Mac a file opens over the whole window, as the web's viewer (boards drive-mac-video-play Q2 A,
    /// drive-file-details 02 C): a plain click, a double click, Space and the menu's Open all open it, and Esc closes it before anything under it.
    func testMacFilesOpenInTheFullWindowViewer() throws {
        let mac = code(try source("Views/DriveViews.swift"))
        XCTAssertTrue(mac.contains("clickToPlay.armed { model.view(entry) }"), "a plain click")
        let primary = try slice(mac, from: "} primaryAction: { ids in", to: ".onKeyPress(.space) {")
        assertOrder(primary, ["if entry.isFolder {", "} else {", "model.view(entry)"], "double click")
        let space = try slice(mac, from: ".onKeyPress(.space) {", to: ".onKeyPress(.return)")
        assertOrder(space, ["entry.isFile else", "model.view(entry)"], "Space")
        let open = try slice(mac, from: "private func openFromMenu(", to: "private var header: some View")
        XCTAssertTrue(open.contains("model.view(entry)"), "the menu's Open")
        let viewer = try slice(mac, from: "struct DriveFileViewer: View {", to: "private func step(")
        assertOrder(viewer, ["DriveLogic.viewerFiles(model.rows)", "Button { model.viewing = nil }",
                             ".keyboardShortcut(.cancelAction)",
                             "if !DriveLogic.hasPreview(entry.name) {",
                             "DriveNoPreviewPage(model: model, entry: entry) { sharing = entry }",
                             "DriveVideoBox(model: model, entry: entry)",
                             "DriveViewerPage(model: model, entry: entry)",
                             "DriveLogic.viewerCounter(", "pill(entry)"], "the viewer")
        let main = code(try source("Views/MainView.swift"))
        XCTAssertTrue(main.contains("DriveFileViewer(model: drive)"), "over the whole window")
    }

    /// On a Mac a plain click on a folder's row opens it, and on a file opens the viewer, as the web's row press
    /// does; neither just selects the row. The menu's Open does the same.
    func testMacPlainClickOpensAFolderOrAFile() throws {
        let mac = code(try source("Views/DriveViews.swift"))
        let change = try slice(mac, from: ".onChange(of: model.selection) { _, selection in",
                               to: ".onChange(of: visibleMarkKeys, initial: true)")
        assertOrder(change, ["if entry.isFolder {", "clickToPlay.armed { model.open(folder: entry.id) }",
                             "} else {", "clickToPlay.armed { model.view(entry) }"],
                    "a plain click")
        let open = try slice(mac, from: "private func openFromMenu(", to: "private var header: some View")
        assertOrder(open, ["if entry.isFolder {", "} else {", "model.view(entry)"], "the menu's Open")
    }

    /// On a Mac a file has no details column or card (owner, 2026-12-16): its name, size, writer and date are under it in
    /// the viewer, and a link to a file opens it there (board drive-file-details 02, C).
    func testMacFilesHaveNoDetails() throws {
        let mac = code(try source("Views/DriveViews.swift"))
        let viewer = try slice(mac, from: "struct DriveFileViewer: View {", to: "private func step(")
        XCTAssertFalse(mac.contains("DriveInspector"), "no details beside the list, or beside or over the file")
        XCTAssertTrue(viewer.contains(".onChange(of: index == nil && (model.listing != nil || model.loadError != nil), initial: true)"),
                      "a file a link names waits for its folder to be read")
        let main = code(try source("Views/MainView.swift"))
        let panel = try slice(main, from: "struct MacPagePanel: View {", to: "private var showsDetail: Bool")
        XCTAssertFalse(panel.contains("drive.selection"), "a selected row adds no column")
        let model = code(try source("DriveModel.swift"))
        let reveal = try slice(model, from: "func reveal(_ entry: DriveEntry) {", to: "private func go(to")
        assertOrder(reveal, ["open(folder: entry.parentId)", "selection = [entry.id]", "if entry.isFile { viewing = entry.id }"], "a link")
    }
}
