import SwiftUI
import OrbitKit

// The Drive chat on iOS and macOS (board docs/mocks/drive-chat/02-native, owner-approved 2026-11-26): the Wiki chat's
// model, panel, composer, history and round button (`WikiChatModel` with `ChatOrigin.drive`, `WikiChatPanel`,
// `WikiChatFab`), docked on Drive. On a Mac the panel is the third column (frames 2-3); on an iPad at a regular width it
// is the Wiki's card, as wide as the Wiki's, docked on the drive's right with the drive the page, opened and folded by
// the Agents button in the drive's toolbar; both open by default until folded away, which this device keeps per account.
// On an iPhone it is a two-height sheet the round button opens (frames 5-8). It is the quiet panel of board drive-chat
// 03 ②: no ↗, a new chat's examples alone over a composer of `+` and Send, and the folder open with the file open (or
// the Mac's selection) said in one grey line under the box instead of chips; no ✕ on the iPad, whose Agents button folds it. A chat's change groups and overwrite questions are cards after their turn; the rows a chat made, moved or
// renamed carry a mark until opened. Trash and Storage have no chat.
//
// Every word is `DriveChatCopy`'s and every rule `DriveChatLogic`'s (OrbitKit), held there to the web.

// MARK: - what every Drive host does

/// Reads the Drive chats and keeps them fresh, follows the folder and the file into the composer's chips, and opens the panel by default where it is a column. Hung on whichever view hosts the
/// panel: the iPad's and the Mac's detail column, the iPhone's Drive stack.
private struct DriveChatLive: ViewModifier {
    @Environment(AppModel.self) private var app
    let chat: WikiChatModel
    /// The panel is a sheet here (a compact width): it never opens on its own.
    let sheet: Bool
    /// Whether the page wears the chat: the drive's files, not Trash or Storage.
    let shown: Bool

    func body(content: Content) -> some View {
        content
            .task(id: app.user?.id) {
                chat.signedIn(app.user?.id)
                await chat.load(spaceID: DriveChatLogic.scope)
                chat.openByDefault(spaceID: DriveChatLogic.scope, settingsOnTop: !shown)
            }
            // Read again while a turn runs (the web's 10 s; the cards' 5 s), and now and then at rest.
            .task(id: chat.presented) {
                while !Task.isCancelled {
                    let working = chat.driveRead?.fab.working ?? false
                    try? await Task.sleep(nanoseconds: (working || chat.presented ? 5 : 20) * 1_000_000_000)
                    guard !Task.isCancelled else { return }
                    await chat.load(spaceID: DriveChatLogic.scope)
                }
            }
            .onChange(of: sheet, initial: true) { _, sheet in
                chat.asSheet = sheet || narrow
                // A panel the page opened folds away at a phone's width and comes back at a wide one.
                chat.openByDefault(spaceID: DriveChatLogic.scope, settingsOnTop: !shown)
            }
            #if os(macOS)
            .onChange(of: narrow, initial: true) { _, narrow in
                chat.asSheet = sheet || narrow
                chat.openByDefault(spaceID: DriveChatLogic.scope, settingsOnTop: !shown)
            }
            #endif
            .onChange(of: shown) { _, shown in chat.openByDefault(spaceID: DriveChatLogic.scope, settingsOnTop: !shown) }
            .onChange(of: followKey, initial: true) { _, _ in follow() }
            // The panel's chat streams while it is open on Drive (`AppModel.syncConsoleFocus`).
            .onChange(of: chat.focusedSessionID) { _, _ in app.syncConsoleFocus() }
            .onAppear { app.syncConsoleFocus() }
            .onDisappear { app.syncConsoleFocus() }
    }

    /// The web keeps the Drive chat closed until Agents opens it in a window narrower than 1200
    /// (`WIKI_CHAT_WIDTH.docked`); the Mac measures the window by the detail column's right edge. Before that width is
    /// known (0) the window counts as narrow too, so the panel never opens by itself on a window that turns out
    /// narrow; both handlers above read this one value, whichever of them runs last.
    private var narrow: Bool {
        #if os(macOS)
        chat.windowWidth < 1200
        #else
        false
        #endif
    }

    /// What the chips follow, as one value to watch.
    private var followKey: String {
        let page = current
        return [page.folderID ?? "/", page.folderName, page.fileIDs.joined(separator: ","), page.fileNames.joined(separator: ",")]
            .joined(separator: "|")
    }

    /// The folder open and the files beside it: on a Mac the list's folder and its selection; elsewhere the Drive stack's
    /// last folder and the file page on top of it.
    private var current: (folderID: String?, folderName: String, fileIDs: [String], fileNames: [String]) {
        guard let drive = app.drive else { return (nil, DriveLogic.title, [], []) }
        #if os(macOS)
        let rows = drive.rows.filter { drive.selection.contains($0.id) }
        return (drive.folderID, drive.folderID == nil ? DriveLogic.title : drive.folderTitle, rows.map(\.id), rows.map(\.name))
        #else
        var folder: (String?, String) = (nil, DriveLogic.title)
        for node in app.nav.path {
            if case .driveFolder(let id, let name) = node { folder = (id, drive.known[id]?.name ?? name) }
        }
        if case .driveFile(let id)? = app.nav.path.last, let entry = drive.known[id] {
            return (folder.0, folder.1, [entry.id], [entry.name])
        }
        return (folder.0, folder.1, [], [])
        #endif
    }

    private func follow() {
        let page = current
        chat.follow(spaceID: DriveChatLogic.scope,
                    page: .folder(folderId: page.folderID, label: page.folderName))
        chat.files(page.fileIDs.isEmpty ? nil : WikiChatLogic.Files(ids: page.fileIDs, names: page.fileNames))
    }
}

extension View {
    fileprivate func driveChatLive(_ chat: WikiChatModel, sheet: Bool, shown: Bool) -> some View {
        modifier(DriveChatLive(chat: chat, sheet: sheet, shown: shown))
    }

    #if os(macOS)
    /// Keeps the Drive chat live on macOS while `MacPagePanel` hosts the right-sidebar panel.
    func driveChatMacLive() -> some View {
        modifier(DriveChatMacLiveHost())
    }
    #endif
}

#if os(macOS)
private struct DriveChatMacLiveHost: ViewModifier {
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        if let chat = app.driveChat, let drive = app.drive {
            content.driveChatLive(chat, sheet: false, shown: DriveChatLogic.shown(drive.place))
        } else {
            content
        }
    }
}
#endif

/// The round button for Drive: the Wiki's, its words the drive's, at the bottom right of the column it is in.
private struct DriveChatButton: View {
    let chat: WikiChatModel
    let compact: Bool

    var body: some View {
        let inset = CGFloat(compact ? WikiChatLogic.Fab.phoneInset : WikiChatLogic.Fab.wideInset)
        WikiChatFab(look: chat.fab(DriveChatLogic.scope),
                    diameter: CGFloat(compact ? WikiChatLogic.Fab.phoneDiameter : WikiChatLogic.Fab.wideDiameter),
                    identifier: "drive-chat-fab") {
            chat.openFromButton(spaceID: DriveChatLogic.scope)
        }
        .padding(.trailing, inset)
        .padding(.bottom, inset)
        .transition(.scale.combined(with: .opacity))
    }
}

// MARK: - the third column (Mac; frames 2-3)

#if os(macOS)
/// Drive's detail column on a Mac: the chat while it is open, else nothing, the files opening in the full-window
/// viewer.
struct DriveChatColumn: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        if let chat = app.driveChat, let drive = app.drive {
            let shown = DriveChatLogic.shown(drive.place)
            Group {
                if shown && chat.presented {
                    panel(chat)
                } else {
                    Color.clear
                        .frame(maxWidth: .infinity, maxHeight: .infinity)
                }
            }
            .animation(.snappy(duration: 0.25), value: chat.presented)
            // The detail column's right edge is the window's.
            .onGeometryChange(for: CGFloat.self, of: { $0.frame(in: .global).maxX }) { chat.windowWidth = $0 }
            .driveChatLive(chat, sheet: false, shown: shown)
        } else {
            Color.clear
        }
    }

    private func panel(_ chat: WikiChatModel) -> some View {
        WikiChatPanel(chat: chat, scope: DriveChatLogic.scope, compact: false)
            .accessibilityIdentifier("drive-chat-panel")
    }
}
#endif

// MARK: - the docked card (iPad regular width)

#if os(iOS)
/// Whether the iPad's Drive has its chat docked: open, on a page that wears it (not Trash or Storage). `MainView` lays
/// Drive out by it: docked, Drive is the middle column and the chat the last (`DriveChatDockedColumn`); folded, Drive
/// alone is the detail, the whole width.
@MainActor
enum DriveChatDock {
    static func shown(_ app: AppModel) -> Bool {
        switch app.driveStack.last {
        case .driveTrash?, .driveStorage?: return false
        default: return true
        }
    }

    static func docked(_ app: AppModel) -> Bool {
        shown(app) && app.driveChat?.presented == true
    }
}

/// The iPad's Drive: the phone's pages, on the section's stack (documents board 01-ios), keeping the chat live
/// (`DriveChatPageHost`) in whichever column it stands.
struct DriveStack: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        // Drive's own stack, not the showing section's (`AppModel.driveStack`).
        NavigationStack(path: Bindable(app).driveStack) {
            DriveFolderPage(folderID: nil, name: DriveLogic.title)
                .navigationDestination(for: NavNode.self) { node in DriveDestination(node: node) }
        }
        .modifier(DriveChatPageHost())
    }
}

/// The iPad's docked Drive chat: the Wiki's card (`WikiChatSideCard`) as its own split-view column, as wide as the Wiki's
/// card, beside the drive's column, so the drive's title, search and toolbar end where it begins. Opened and folded by
/// the Agents button in the drive's toolbar (`DriveAgentsToolbarButton`); no round button, no ✕. Its own column rather
/// than `.inspector` or an inset on the drive's stack: on iPadOS 26 the inspector shares the split view's toolbar and
/// draws glass, and the stack's navigation bar spans any inset beside it.
struct DriveChatDockedColumn: View {
    @Environment(AppModel.self) private var app

    var body: some View {
        if let chat = app.driveChat {
            WikiChatSideCard(chat: chat, scope: DriveChatLogic.scope)
                .accessibilityIdentifier("drive-chat-panel")
        }
    }
}

/// What the drive's stack carries for its chat: the chat read and kept live while Drive shows.
private struct DriveChatPageHost: ViewModifier {
    @Environment(AppModel.self) private var app

    func body(content: Content) -> some View {
        if let chat = app.driveChat {
            let shown = DriveChatDock.shown(app)
            content
                .driveChatLive(chat, sheet: false, shown: shown)
        } else {
            content
        }
    }
}

/// The web's Agents button (board drive-web 01 ①④) in an iPad Drive page's toolbar: it opens the docked chat and folds
/// it away again; filled while the panel is open, with the amber count of what waits on the owner.
struct DriveAgentsToolbarButton: View {
    @Environment(AppModel.self) private var app

    /// Read from the chat, not the environment: a page pushed on the drive's stack does not inherit what the stack
    /// was given. Never where the chat is a sheet (an iPhone, which has the round button), nor on Trash or Storage.
    var body: some View {
        if let chat = app.driveChat, !chat.asSheet, DriveChatDock.shown(app) {
            let look = chat.fab(DriveChatLogic.scope)
            Button {
                if chat.presented { chat.closeByOwner() } else { chat.openFromButton(spaceID: DriveChatLogic.scope) }
            } label: {
                Label("Agents", systemImage: chat.presented ? "ellipsis.bubble.fill" : "ellipsis.bubble")
            }
            .badge(look.count)
            .accessibilityLabel(look.count > 0 ? "Agents, \(look.count) need you" : "Agents")
            .accessibilityIdentifier("drive-chat-fab")
        }
    }
}
#endif

// MARK: - the sheet (iPhone, iPad compact; frames 5-8)

#if os(iOS)
/// The iPhone's Drive stack with its chat: the round button at the bottom right of every Drive page but Trash and
/// Storage, and the two-height sheet it opens, whose half height leaves the list behind it scrollable. Never open on
/// its own.
private struct DriveChatSheetHost: ViewModifier {
    @Environment(AppModel.self) private var app
    @State private var detent: PresentationDetent = .medium

    func body(content: Content) -> some View {
        if let chat = app.driveChat {
            let shown: Bool = {
                // Select's Move and Trash bar sits where the button would (docs/mocks/drive-ios-files-native ⑤).
                if app.drive?.selecting == true { return false }
                switch app.nav.path.last {
                case .driveTrash?, .driveStorage?: return false
                // A picture or a video opens full screen (05-ios-picture-viewer; owner 12-03 for a video): nothing floats over it.
                case .driveFile(let id)?:
                    guard let entry = app.drive?.known[id] else { return true }
                    return ![DriveLogic.Preview.picture, .video].contains(DriveLogic.preview(name: entry.name, size: entry.sizeBytes))
                default: return true
                }
            }()
            content
                .safeAreaInset(edge: .bottom, spacing: 0) {
                    Color.clear.frame(height: shown ? CGFloat(WikiChatLogic.Fab.footClearance) : 0)
                }
                .overlay(alignment: .bottomTrailing) {
                    if shown && !chat.presented { DriveChatButton(chat: chat, compact: true) }
                }
                .animation(.snappy(duration: 0.25), value: chat.presented)
                .sheet(isPresented: Binding(get: { chat.presented }, set: { if !$0 { chat.close() } })) {
                    WikiChatPanel(chat: chat, scope: DriveChatLogic.scope, compact: true,
                                  expanded: detent == .large, onExpand: { detent = .large })
                        .presentationDetents([.medium, .large], selection: $detent)
                        .presentationBackgroundInteraction(.enabled(upThrough: .medium))
                        .presentationContentInteraction(.scrolls)
                        .presentationDragIndicator(.visible)
                        .accessibilityIdentifier("drive-chat-panel")
                }
                .onChange(of: chat.presented) { _, open in if open && chat.focusCard == nil { detent = .medium } }
                .driveChatLive(chat, sheet: true, shown: shown)
        } else {
            content
        }
    }
}

extension View {
    /// The Drive chat on the iPhone's Drive stack (`DriveChatSheetHost`).
    func driveChatSheetHost() -> some View { modifier(DriveChatSheetHost()) }
}
#endif

// MARK: - New Drive chat

struct DriveChatNewBody: View {
    @Environment(AppModel.self) private var model
    let chat: WikiChatModel
    let scope: String

    var body: some View {
        let cloud = chat.driveRead?.cloud
        let managed = model.managedRunner?.status
        let managementState = cloud?.runnerId == managed?.runnerId ? managed?.managementState : nil
        switch DriveChatLogic.cloudFrame(cloud, managementState: managementState) {
        case .ready, .asleep:
            VStack(spacing: 0) {
                // The examples alone, over the box (board drive-chat 03 ② ②): no Runs on line, no empty-state words.
                GeometryReader { geometry in
                    ScrollView {
                        VStack(spacing: 0) {
                            Spacer(minLength: 0)
                            if chat.draftText.trimmingCharacters(in: .whitespacesAndNewlines).isEmpty {
                                examples
                            }
                        }
                        .padding(.horizontal, 16)
                        .padding(.vertical, 12)
                        .frame(maxWidth: .infinity, minHeight: geometry.size.height)
                    }
                    .defaultScrollAnchor(.bottom)
                }
                if cloud?.state == .asleep {
                    Text(DriveChatCopy.asleep)
                        .font(.orbitLabel)
                        .foregroundStyle(.secondary)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 16)
                        .padding(.vertical, 8)
                }
                WikiChatNewComposer(chat: chat, spaceID: scope, workspaceID: nil)
                    .id(cloud?.seed)
            }
        case .blocked(let title, let detail, let action):
            GeometryReader { geometry in
                ScrollView {
                    VStack(spacing: 10) {
                        Text(title).font(.orbitSubtext.weight(.semibold))
                        if let detail {
                            Text(detail).font(.orbitSubtext).foregroundStyle(.secondary)
                        }
                        if action == .setUp {
                            Button(DriveChatLogic.CloudAction.setUp.rawValue) { perform(.setUp, runnerID: nil) }
                                .buttonStyle(.borderedProminent)
                                .disabled(model.managedRunner?.acting == true)
                            if let error = model.managedRunner?.errorText {
                                Text(error).font(.orbitLabel).foregroundStyle(.secondary)
                            }
                        } else if let action {
                            Button(action.rawValue) { perform(action, runnerID: cloud?.runnerId) }
                                .buttonStyle(.plain)
                                .foregroundStyle(Color.accentColor)
                        }
                    }
                    .multilineTextAlignment(.center)
                    .padding(24)
                    .frame(maxWidth: .infinity, minHeight: geometry.size.height)
                }
            }
        }
    }

    private func perform(_ action: DriveChatLogic.CloudAction, runnerID: String?) {
        switch action {
        case .openCloud:
            if let runnerID { navigate { model.route(to: .runner(runnerID)) } }
        case .addModel:
            navigate { model.openProviders() }
        case .setUp:
            Task {
                guard let managed = model.managedRunner else { return }
                await managed.load()
                await managed.ensure()
                await chat.load(spaceID: scope)
            }
        }
    }

    private func navigate(_ action: @escaping @MainActor () -> Void) {
        let folded = chat.foldForSheet()
        Task { @MainActor in
            if folded { try? await Task.sleep(nanoseconds: 350_000_000) }
            action()
        }
    }

    /// The origin's examples, one outlined row each, the panel's width, left-aligned (board drive-chat 03 ② ②).
    private var examples: some View {
        VStack(spacing: 8) {
            ForEach(DriveChatCopy.examples, id: \.self) { example in
                Button {
                    chat.fillDraft(example)
                } label: {
                    Text(example)
                        .font(.orbitSubtext)
                        .foregroundStyle(.secondary)
                        .multilineTextAlignment(.leading)
                        .frame(maxWidth: .infinity, alignment: .leading)
                        .padding(.horizontal, 12)
                        .padding(.vertical, 9)
                        .overlay(RoundedRectangle(cornerRadius: 10).strokeBorder(Color.secondary.opacity(0.3)))
                        .contentShape(RoundedRectangle(cornerRadius: 10))
                }
                .buttonStyle(.plain)
                .accessibilityIdentifier("chat-example")
            }
        }
    }

}

// MARK: - the cards (frames 2, 3, 7, 8)

/// A Drive chat's card in its conversation, by its id: a change group or an overwrite question.
struct DriveChatCardSlot: View {
    let chat: WikiChatModel
    let id: String

    var body: some View {
        switch chat.driveCard(id) {
        case .changes(let group)?:
            DriveChangesCard(chat: chat, group: group)
        case .question(let question)?:
            DriveReplaceCard(chat: chat, question: question)
        case nil:
            EmptyView()
        }
    }
}

/// The frame every Drive card shares: a tinted head with its title and state, its body, its buttons.
private struct DriveCardFrame<Body: View, Actions: View>: View {
    let title: String
    let state: String?
    let tone: DriveChatLogic.CardTone
    @ViewBuilder let content: () -> Body
    @ViewBuilder let actions: () -> Actions
    var hasActions = true

    private var tint: Color {
        switch tone {
        case .done: return .green
        case .needsYou: return .orange
        case .quiet: return .secondary
        }
    }

    var body: some View {
        VStack(alignment: .leading, spacing: 0) {
            HStack(spacing: 8) {
                Text(title).font(.orbitSubtext.weight(.semibold))
                Spacer(minLength: 8)
                if let state {
                    Text(state)
                        .font(.orbitLabel.weight(.medium))
                        .foregroundStyle(tone == .quiet ? Color.secondary : tint)
                }
            }
            .padding(.horizontal, 12)
            .padding(.vertical, 9)
            .frame(maxWidth: .infinity, alignment: .leading)
            .background(tint.opacity(tone == .quiet ? 0.08 : 0.12))
            VStack(alignment: .leading, spacing: 4) {
                content()
            }
            .font(.orbitSubtext)
            .padding(.horizontal, 12)
            .padding(.vertical, 8)
            .frame(maxWidth: .infinity, alignment: .leading)
            if hasActions {
                Divider()
                actions()
                    .padding(.horizontal, 12)
                    .padding(.vertical, 9)
            }
        }
        .background(Color.driveCardBackground, in: RoundedRectangle(cornerRadius: 12, style: .continuous))
        .clipShape(RoundedRectangle(cornerRadius: 12, style: .continuous))
        .overlay(RoundedRectangle(cornerRadius: 12, style: .continuous).strokeBorder(Color.secondary.opacity(0.22)))
        .accessibilityElement(children: .contain)
    }
}

/// A card's button: small and outlined in a column; on a phone a filled bar sharing the width (frames 7-8).
private struct DriveCardButton: View {
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var hSize
    #endif
    let title: String
    var primary = false
    var disabled = false
    let action: () -> Void

    private var fill: Bool {
        #if os(iOS)
        return hSize == .compact
        #else
        return false
        #endif
    }

    var body: some View {
        if fill {
            Button(action: action) {
                Text(title)
                    .font(.body.weight(.semibold))
                    .foregroundStyle(primary ? Color.white : Color.accentColor)
                    .frame(maxWidth: .infinity, minHeight: 40)
                    .background(primary ? Color.accentColor : Color.secondary.opacity(0.12),
                                in: RoundedRectangle(cornerRadius: 10, style: .continuous))
                    .contentShape(Rectangle())
            }
            .buttonStyle(.plain)
            .disabled(disabled)
            .opacity(disabled ? 0.5 : 1)
        } else if primary {
            Button(title, action: action)
                .buttonStyle(.borderedProminent)
                .controlSize(.small)
                .disabled(disabled)
        } else {
            Button(title, action: action)
                .buttonStyle(.bordered)
                .controlSize(.small)
                .disabled(disabled)
        }
    }
}

/// One turn's changes (frames 2, 7): the result first, the first four items, `and N more`, Show all, Undo — or, held
/// past 200, `N changes waiting for Apply` and Apply; once undone, what Undo left as it was.
struct DriveChangesCard: View {
    let chat: WikiChatModel
    let group: DriveChatChangeGroup
    @State private var all = false

    var body: some View {
        let look = DriveChatLogic.changesLook(group, all: all, pressing: chat.pressing.contains("group:\(group.id)"))
        let hasActions = look.toggle != nil || look.undo || look.apply
        DriveCardFrame(title: DriveChatCopy.changesTitle, state: look.state, tone: look.tone, content: {
            if let pending = look.pending { Text(pending) }
            ForEach(look.lines) { line in
                HStack(alignment: .firstTextBaseline, spacing: 8) {
                    Text(line.kind)
                        .font(.orbitLabel.weight(.semibold))
                        .foregroundStyle(.secondary)
                        .frame(width: 76, alignment: .leading)
                    Text(line.detail)
                        .fixedSize(horizontal: false, vertical: true)
                        .frame(maxWidth: .infinity, alignment: .leading)
                }
            }
            if let more = look.more { Text(more).font(.orbitLabel).foregroundStyle(.secondary).padding(.top, 2) }
            if let skipped = look.skipped { Text(skipped) }
            if let failed = chat.pressFailed(card: "group:\(group.id)") {
                Text(failed).font(.orbitLabel).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
            }
        }, actions: {
            HStack(spacing: 8) {
                if let toggle = look.toggle { DriveCardButton(title: toggle) { all.toggle() } }
                if look.apply {
                    DriveCardButton(title: DriveChatCopy.apply, primary: true, disabled: look.busy) {
                        Task { await chat.press(group, apply: true) }
                    }
                }
                if look.undo {
                    DriveCardButton(title: DriveChatCopy.undo, disabled: look.busy) {
                        Task { await chat.press(group, apply: false) }
                    }
                }
            }
        }, hasActions: hasActions)
        .accessibilityIdentifier("drive-changes-card")
    }
}

/// An overwrite the chat would not make on its own (frames 3, 8): both files — path, size, who wrote it, when — and
/// Keep both above Replace; once answered, what it did.
struct DriveReplaceCard: View {
    #if os(iOS)
    @Environment(\.horizontalSizeClass) private var hSize
    #endif
    let chat: WikiChatModel
    let question: DriveChatQuestion

    private var stacked: Bool {
        #if os(iOS)
        return hSize == .compact
        #else
        return false
        #endif
    }

    var body: some View {
        let open = DriveChatLogic.needsYou(question)
        let busy = chat.pressing.contains("question:\(question.id)") || question.status == .answering
        DriveCardFrame(title: DriveChatCopy.replaceTitle, state: open ? DriveChatCopy.needsYou : nil,
                       tone: open ? .needsYou : .quiet, content: {
            file(DriveChatCopy.alreadyThere, question.existing)
            file(DriveChatCopy.incoming, question.moving)
            if let note = DriveChatLogic.questionNote(question) {
                Text(note).foregroundStyle(.secondary).fixedSize(horizontal: false, vertical: true)
            }
            if let failed = chat.pressFailed(card: "question:\(question.id)") {
                Text(failed).font(.orbitLabel).foregroundStyle(.red).fixedSize(horizontal: false, vertical: true)
            }
        }, actions: {
            let keep = DriveCardButton(title: DriveChatCopy.keepBoth, primary: true, disabled: busy) {
                Task { await chat.answer(question, .keepBoth) }
            }
            let replace = DriveCardButton(title: DriveChatCopy.replace, disabled: busy) {
                Task { await chat.answer(question, .replace) }
            }
            if stacked {
                VStack(spacing: 8) { keep; replace }
            } else {
                HStack(spacing: 8) { keep; replace }
            }
        }, hasActions: open)
        .accessibilityIdentifier("drive-replace-card")
    }

    private func file(_ label: String, _ file: DriveChatQuestionFile) -> some View {
        let facts = DriveChatLogic.facts(file)
        return VStack(alignment: .leading, spacing: 1) {
            Text(label).font(.orbitLabel.weight(.semibold)).foregroundStyle(.secondary)
            Text(facts.path).fixedSize(horizontal: false, vertical: true)
            Text(facts.line).font(.orbitLabel).foregroundStyle(.secondary)
        }
        .padding(.vertical, 2)
    }
}

// MARK: - the marks (frames 2, 5)

/// `New`, `Moved` or `Renamed` after a row's name, until the row is opened.
struct DriveMarkPill: View {
    let mark: DriveChatLogic.Mark

    var body: some View {
        let tint: Color = mark == .new ? .green : .blue
        Text(mark.rawValue)
            .font(.orbitRowNote.weight(.semibold))
            .foregroundStyle(tint)
            .padding(.horizontal, 7)
            .padding(.vertical, 1)
            .background(tint.opacity(0.16), in: Capsule())
            .fixedSize()
            .accessibilityLabel(mark.rawValue)
    }
}

extension Color {
    /// A card's ground: white in light mode, the system's raised ground in dark.
    static var driveCardBackground: Color {
        #if os(iOS)
        Color(uiColor: .systemBackground)
        #else
        Color(nsColor: .textBackgroundColor)
        #endif
    }

    /// The light green a marked row's background takes (board ②: `#eefaf1`).
    static let driveMarkedRow = Color.green.opacity(0.09)
}
