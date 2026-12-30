import SwiftUI
import OrbitKit

/// A workspace opened from the Move panel's second group (docs/session-folders-move-design.md §4,
/// §5.3; mock 03 ①): pushed in the panel's own stack, the workspace's name over the session's title,
/// Done at the top right. One group, the folders the session can be filed in there — No Folder, each
/// folder with its count, New Folder… — and under it a sentence saying which runner the session goes
/// to and how the conversation carries over.
///
/// A tap asks first, always, since the session leaves its workspace (`Move to <workspace>?`, its body
/// put together from the server's answer). The button is Move: one request, which on a session still
/// held waits while the server lets it go (`AppModel.moveSession(_:to:…)`), the panel saying Moving….
/// Moved, the panel closes on the app's toast; refused, an alert says why and the panel reads the
/// server's answer again.
struct SessionMoveTargetPage: View {
    @Environment(AppModel.self) private var app
    @Environment(\.l10n) private var l10n
    private var words: SessionMoveCopy.Words { SessionMoveCopy.Words(l10n) }
    let session: Session
    /// The workspace the session is in now, which keeps its changes.
    let workspace: Agent
    /// The workspace the row was opened for, as the panel had it then.
    let target: SessionMoveTarget
    /// The panel's latest answer: what the confirmation says.
    let answer: SessionMoveTargets
    /// Closes the panel: Done, and a move that went through.
    let close: () -> Void
    /// Asks the panel to read the server's answer again.
    let reload: () async -> Void

    /// The folder a tap picked — nil inside for No Folder — while its confirmation is up.
    @State private var picked: Pick?
    /// The step a confirmed move is on; nil when none is under way.
    @State private var moving = false
    /// Why the last move didn't go through, shown as an alert.
    @State private var failure: String?
    /// New Folder…'s name prompt, its draft, the wait on the server, and a refusal.
    @State private var naming = false
    @State private var draft = ""
    @State private var creating = false
    @State private var createFailure: String?
    /// Folders made from this page, until the server's answer lists them.
    @State private var made: [SessionMoveFolder] = []

    private struct Pick: Equatable {
        let folder: SessionMoveFolder?
    }

    var body: some View {
        List {
            Section {
                Button { picked = Pick(folder: nil) } label: { row(nil) }
                    .buttonStyle(.plain)
                ForEach(SessionWorkspaceMoveLogic.folders(of: current, adding: made)) { folder in
                    Button { picked = Pick(folder: folder) } label: { row(folder) }
                        .buttonStyle(.plain)
                }
                Button { naming = true } label: {
                    HStack(spacing: 12) {
                        Image(systemName: "folder.badge.plus")
                            .frame(width: 24)
                            .accessibilityHidden(true)
                        Text(words.newFolder)
                        Spacer(minLength: 8)
                        if creating { ProgressView() }
                    }
                }
            } header: {
                Text(SessionMoveCopy.folderGroup(workspace: current.name, l10n: l10n))
            } footer: {
                Text(blocked ?? SessionMoveCopy.targetFooter(current, l10n: l10n))
            }
            .disabled(blocked != nil)
        }
        .disabled(creating || moving)
        .safeAreaInset(edge: .bottom) {
            if moving {
                HStack(spacing: 10) {
                    ProgressView()
                    Text(words.moving)
                }
                .padding(.horizontal, 18)
                .padding(.vertical, 12)
                .background(.regularMaterial, in: Capsule())
                .padding(.bottom, 8)
            }
        }
        .navigationTitle(current.name)
        #if os(iOS)
        .navigationBarTitleDisplayMode(.inline)
        #endif
        .navigationBarBackButtonHidden(moving)
        .interactiveDismissDisabled(moving)
        .toolbar {
            ToolbarItem(placement: .principal) { title }
            ToolbarItem(placement: .confirmationAction) {
                Button(words.done) { close() }
                    .disabled(moving)
            }
        }
        .alert(SessionMoveCopy.confirmTitle(current, answer, l10n: l10n), isPresented: confirming, presenting: picked) { pick in
            Button(words.cancel, role: .cancel) {}
            Button(words.confirmAction) { move(pick) }
                .keyboardShortcut(.defaultAction)
        } message: { _ in
            Text(SessionMoveCopy.confirmMessage(answer, to: current, from: workspace.name, l10n: l10n))
        }
        .alert(words.couldNotMove, isPresented: failed) {
            Button(words.ok, role: .cancel) {}
        } message: {
            Text(failure ?? "")
        }
        .alert(words.newFolderTitle, isPresented: $naming) {
            TextField(words.folderNamePlaceholder, text: $draft)
            Button(words.create) { create() }
                .keyboardShortcut(.defaultAction)
            Button(words.cancel, role: .cancel) {}
        } message: {
            Text(words.newFolderMessage)
        }
        .alert(words.couldNotCreate, isPresented: createFailed) {
            Button(words.ok, role: .cancel) {}
        } message: {
            Text(createFailure ?? "")
        }
    }

    /// The workspace as the panel's latest answer has it — the page outlives the answer it was opened
    /// from, which a move that didn't go through reads again.
    private var current: SessionMoveTarget {
        answer.targets.first { $0.workspaceId == target.workspaceId } ?? target
    }

    /// Why the session can't go here now — it can't leave at all, or not to this workspace — after an
    /// answer read since the page opened. Its folders are greyed and this is said under them.
    private var blocked: String? {
        answer.reason ?? current.reason
    }

    /// The workspace's name over the session's title, as the panel's own title is drawn.
    private var title: some View {
        VStack(spacing: 1) {
            Text(current.name)
                .font(.headline)
                .lineLimit(1)
            Text(SessionHeader.title(for: session, fallbackAgent: workspace.name))
                .font(.caption)
                .foregroundStyle(.secondary)
                .lineLimit(1)
                .truncationMode(.tail)
        }
        .frame(maxWidth: 240)
        .accessibilityElement(children: .combine)
    }

    /// A place there to file the session: No Folder, or a folder with its count. Nothing is ticked —
    /// the session isn't in this workspace yet.
    private func row(_ folder: SessionMoveFolder?) -> some View {
        HStack(spacing: 12) {
            Image(systemName: folder == nil ? "tray" : "folder")
                .foregroundStyle(folder == nil ? Color.secondary : Color.indigo)
                .frame(width: 24)
                .accessibilityHidden(true)
            Text(folder?.name ?? words.noFolder)
                .foregroundStyle(.primary)
                .lineLimit(1)
            Spacer(minLength: 8)
            if let folder {
                Text("\(folder.sessionCount)")
                    .monospacedDigit()
                    .foregroundStyle(.secondary)
            }
        }
        .contentShape(Rectangle())
    }

    /// The confirmed move: the panel says Moving…, closes once the session is there, and otherwise
    /// says why it isn't and reads the server's answer again.
    private func move(_ pick: Pick) {
        moving = true
        Task {
            let refused = await app.moveSession(session.id, to: current, folder: pick.folder?.id)
            moving = false
            if let refused {
                failure = refused
                await reload()
            } else {
                close()
            }
        }
    }

    /// Create: the folder in this workspace, then the confirmation to move the session into it. A
    /// name the server refuses keeps the page with the reason, and the draft for another try.
    private func create() {
        guard let name = SessionMoveLogic.folderName(draft) else { return }
        creating = true
        Task {
            do {
                let folder = try await app.createTargetFolder(named: name, inWorkspace: current.workspaceId)
                let filed = SessionMoveFolder(id: folder.id, name: folder.name)
                made.append(filed)
                draft = ""
                creating = false
                picked = Pick(folder: filed)
            } catch {
                creating = false
                createFailure = SessionMoveCopy.createFailure(error, name: name, workspace: current.name, l10n: l10n)
            }
        }
    }

    private var confirming: Binding<Bool> {
        Binding(get: { picked != nil }, set: { if !$0 { picked = nil } })
    }

    private var failed: Binding<Bool> {
        Binding(get: { failure != nil }, set: { if !$0 { failure = nil } })
    }

    private var createFailed: Binding<Bool> {
        Binding(get: { createFailure != nil }, set: { if !$0 { createFailure = nil } })
    }
}
