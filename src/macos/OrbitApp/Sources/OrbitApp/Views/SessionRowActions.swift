import SwiftUI
import OrbitKit

// Row-level session actions for each agent's Open/Completed/Trash lists. Two surfaces,
// deliberately paired:
//   • swipeActions — the iOS accelerator, mapped to the platform convention (NOT the first-draft
//     request, which had them reversed):
//       – leading  (swipe right) → the positive actions: Complete/Pin (Move to Open in Completed and
//         Trash)
//       – trailing (swipe left)  → Delete, red, destructive, and `allowsFullSwipe: false` so a
//         stray full swipe can't fire it — the user must tap the revealed button. On iOS, Share
//         (blue) and Move (indigo) sit inside it, so the row reads Share · Move · Delete from left
//         to right: Share opens the session page's share panel, Move the Move panel
//         (docs/session-folders-move-design.md §2). Trash has neither, since a trashed session can't
//         be shared (docs/share-links-design.md §3) or filed.
//     On iOS 26 the compact list's rows draw these themselves as circles (`circleSwipeActions`):
//     the system draws its own at this row's height as squashed capsules. Both are drawn from the
//     same action lists.
//   • contextMenu — the cross-platform "source of truth": the same actions on a long-press (iOS) or
//     right-click (macOS), so they're discoverable and reachable by VoiceOver, and so macOS (where
//     row swiping is awkward) still has them.
// Delete is a soft-delete to the trash and offers Undo (see `AppModel`), so both swipe and menu are
// safe. The Trash tab's Delete is instead a permanent purge — irreversible, so it's gated behind a
// confirmation and offers no Undo.

/// The Pin and Move a session row and a project's row both draw: a project row's subject is its
/// coordinator, so the one implementation acts on whatever session the row is backed by.
@MainActor
enum SessionRowAction {
    static func pin(_ session: Session, in model: AppModel) -> RowSwipeAction {
        let pinned = session.pinnedAt != nil
        return RowSwipeAction(title: model.l10n.t(pinned ? OrbitL10n.Sessions.listUnpin : OrbitL10n.Sessions.listPin),
                              systemImage: pinned ? "pin.slash" : "pin", tint: .indigo) {
            model.setPinned(session, pinned: !pinned)
        }
    }

    static func move(l10n: OrbitL10n = OrbitL10n(.en), _ perform: @escaping () -> Void) -> RowSwipeAction {
        RowSwipeAction(title: l10n.t(OrbitL10n.Sessions.folderMove), systemImage: "folder", tint: .indigo, perform: perform)
    }
}

/// What can be done to the rows picked with Shift/⌘-click on the Mac's list, all at once.
enum SessionPickAction { case complete, trash, restore, purge }

/// The rows picked on the Mac's list (more than one) and what acts on them: a picked row's menu offers
/// the bulk actions in place of its own (docs/mocks/session-multi-select-trash).
struct SessionPick: Equatable {
    let ids: [String]
    let act: (SessionPickAction) -> Void

    static func == (lhs: SessionPick, rhs: SessionPick) -> Bool {
        lhs.ids == rhs.ids
    }
}

private struct SessionPickKey: EnvironmentKey {
    static let defaultValue: SessionPick? = nil
}

extension EnvironmentValues {
    var sessionPick: SessionPick? {
        get { self[SessionPickKey.self] }
        set { self[SessionPickKey.self] = newValue }
    }
}

/// A plain session's row: `AgentSessionRow` through the shared shell (`SessionListRow`), with this
/// session's actions. The rename editor and the purge confirmation live here, at the row's level.
struct SessionRow: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    let session: Session
    /// How this row's container navigates (see `SessionRowNavigation`).
    var navigation: SessionRowNavigation = .selection
    /// The tab this row is shown under; `nil` means an Open-list surface.
    /// `.completed` and `.trash` swap the positive action from Complete to Move to Open; `.trash` also
    /// swaps the destructive action from a soft-delete to an irreversible purge (behind a
    /// confirmation) and drops Pin — a trashed session isn't orderable.
    var scope: SessionView? = nil
    /// The project this row belongs to where the list has no row for that project (owner 2026-11-07,
    /// option A): its progress leads the second line, as it leads a project row's.
    var projectMark: SessionProjectMark? = nil
    /// Opens the tag picker for this row (set by the list, which owns the sheet). `nil` on surfaces
    /// without a tag library on hand, where the "Tags…" item is hidden.
    var onTag: (() -> Void)? = nil
    /// Hands this row to the list, which owns the share panel's sheet. Read on iOS only — see
    /// `shareAction`.
    var onShare: (() -> Void)? = nil
    /// Hands this row to the list, which owns the Move panel's sheet — see `moveAction`.
    var onMove: (() -> Void)? = nil
    /// Opens the sessions page of the project this row belongs to, where the list has no row for that
    /// project: a member in a workspace its coordinator does not run in (owner 2026-11-07,
    /// docs/mocks/project-rows-by-workspace, option A). The long press's Sessions, since the progress
    /// mark that says so is too small to press on a phone. Such a member is a row of its own, so it also
    /// moves on its own. `nil` everywhere else.
    var onSessions: (() -> Void)? = nil
    /// What a tap opens; nil opens this session itself.
    var onOpen: (() -> Void)? = nil
    /// Whether the row may be dragged onto a folder (the Mac and the iPad).
    var draggable = false
    var drag: SessionDragState? = nil
    /// The next row in the same section on macOS, so this row hides its bottom hairline when the
    /// row directly below it is selected or hovered.
    var nextSessionID: String? = nil
    private var isCompleted: Bool {
        scope == .completed || (scope == .all && session.effectiveLifecycleState == .completed)
    }
    private var isTrash: Bool { scope == .trash }
    private var canComplete: Bool { session.capabilities?.canComplete ?? true }
    private var canRestore: Bool { session.capabilities?.canRestore ?? true }
    private var canPerformPositiveAction: Bool {
        isCompleted || isTrash ? canRestore : canComplete
    }
    private var isPinned: Bool { session.pinnedAt != nil }

    var body: some View {
        SessionListRow(
            subject: session, nextSessionID: nextSessionID, navigation: navigation, onOpen: onOpen,
            leading: leadingActions, trailing: trailingActions,
            leadingFullSwipe: canPerformPositiveAction,
            draggable: draggable, drag: drag,
            dragTitle: session.title ?? l10n.t(OrbitL10n.Sessions.listUntitled),
            hoverMenuItems: { pick in
                #if os(macOS)
                SessionRowContextMenu.menuNodes(
                    session: session, model: model, pick: pick, scope: scope,
                    onTag: onTag, onMove: onMove, onSessions: onSessions
                )
                #else
                []
                #endif
            },
            content: { AgentSessionRow(session: session, deleted: isTrash, projectMark: projectMark).equatable() },
            menu: {
                SessionRowMenu(sessionID: session.id, isCompleted: isCompleted, isTrash: isTrash) { menu }
            })
    }

    @ViewBuilder private var menu: some View {
        // The project's sessions, in a group of their own above this session's actions.
        if let onSessions {
            Section {
                Button(action: onSessions) { Label(SessionProjectCopy.Words(l10n).sessions, systemImage: "list.bullet") }
            }
        }
        // Rename stays out of the swipe actions — it opens an editor rather than performing
        // the action, which is not what a swipe promises. Trash matches web, where the
        // header title isn't editable for a trashed session.
        if !isTrash { renameButton }
        if !isTrash { pinAction.menuItem }
        if !isTrash, let onTag {
            Button { onTag() } label: { Label(l10n.t(OrbitL10n.Sessions.tagTagsEllipsis), systemImage: "tag") }
        }
        positiveAction.menuItem
        // Share…, as the task and project menus spell the item that opens this same panel.
        if let shareAction {
            Button(action: shareAction.perform) {
                Label(l10n.t(OrbitL10n.Sessions.listShareEllipsis), systemImage: shareAction.systemImage)
            }
        }
        // Move… after it, so the menu's tail runs Share… · Move… · Delete as the swipe does.
        if let moveAction {
            Button(action: moveAction.perform) {
                Label(l10n.t(OrbitL10n.Sessions.folderMoveEllipsis), systemImage: moveAction.systemImage)
            }
        }
        Divider()
        deleteAction.menuItem
    }

    /// Each side's swipe actions from the screen edge inward; the first leading one is what a full
    /// swipe performs.
    private var leadingActions: [RowSwipeAction] {
        isTrash ? [positiveAction] : [positiveAction, pinAction]
    }

    /// Delete outermost, then Move, then Share: left to right the row reads Share · Move · Delete.
    private var trailingActions: [RowSwipeAction] {
        [deleteAction] + [moveAction, shareAction].compactMap { $0 }
    }

    /// The session page's share panel, which the list presents for this row. iOS only — the Mac
    /// shares from the session page's window toolbar — and never in Trash.
    private var shareAction: RowSwipeAction? {
        #if os(iOS)
        guard !isTrash, let onShare else { return nil }
        return RowSwipeAction(title: l10n.t(OrbitL10n.Sessions.listShare), systemImage: "square.and.arrow.up", tint: .blue, perform: onShare)
        #else
        return nil
        #endif
    }

    /// The Move panel, which the list presents for this row (docs/session-folders-move-design.md §4).
    /// Every platform's, as the folders are; never in Trash.
    private var moveAction: RowSwipeAction? {
        guard !isTrash, let onMove else { return nil }
        // A member moves with its project's row, unless the list has no row for that project here.
        if onSessions == nil, let membership = session.projectMembership, membership.role != .coordinator { return nil }
        return SessionRowAction.move(l10n: l10n, onMove)
    }

    private var positiveAction: RowSwipeAction {
        if isCompleted || isTrash {
            return RowSwipeAction(title: l10n.t(OrbitL10n.Sessions.listMoveToOpen), systemImage: "tray.and.arrow.up", tint: .blue,
                                  isEnabled: canRestore) { model.moveSessionToOpen(session.id) }
        }
        return RowSwipeAction(title: l10n.t(OrbitL10n.Sessions.listComplete),
                              systemImage: "checkmark.circle", tint: .green,
                              isEnabled: canComplete) {
            model.sessionCompletionConfirmation = model.completeSession(session.id)
        }
    }

    private var renameButton: some View {
        Button {
            model.requestRenameSession(session)
        } label: {
            Label(l10n.t(OrbitL10n.Sessions.listRename), systemImage: "pencil")
        }
    }

    private var pinAction: RowSwipeAction {
        SessionRowAction.pin(session, in: model)
    }

    private var deleteAction: RowSwipeAction {
        if isTrash {
            return RowSwipeAction(title: l10n.t(OrbitL10n.Sessions.listDeletePermanently), systemImage: "trash.slash", tint: .red,
                                  role: .destructive) { model.requestPurgeSession(session.id) }
        }
        return RowSwipeAction(title: l10n.t(OrbitL10n.Sessions.listDelete), systemImage: "trash", tint: .red,
                              role: .destructive) { model.deleteSession(session.id) }
    }
}

extension SessionRow: Equatable {
    static func == (lhs: SessionRow, rhs: SessionRow) -> Bool {
        lhs.session == rhs.session
            && lhs.navigation == rhs.navigation
            && lhs.scope == rhs.scope
            && lhs.projectMark == rhs.projectMark
            && lhs.draggable == rhs.draggable
            && lhs.drag === rhs.drag
            && (lhs.onTag != nil) == (rhs.onTag != nil)
            && (lhs.onShare != nil) == (rhs.onShare != nil)
            && (lhs.onMove != nil) == (rhs.onMove != nil)
            && (lhs.onSessions != nil) == (rhs.onSessions != nil)
            && (lhs.onOpen != nil) == (rhs.onOpen != nil)
    }
}

/// Lazily evaluated context menu for a plain session row, installed as a child `View` inside
/// `LazyContextMenu` so macOS's unary `SessionListEntryRow` keeps `SessionRow.body` branch-free.
#if os(macOS)
struct SessionRowContextMenu: View {
    @Environment(AppModel.self) private var model
    @Environment(\.l10n) private var l10n
    let session: Session
    var scope: SessionView? = nil
    var onTag: (() -> Void)? = nil
    var onMove: (() -> Void)? = nil
    var onSessions: (() -> Void)? = nil
    private var isCompleted: Bool {
        scope == .completed || (scope == .all && session.effectiveLifecycleState == .completed)
    }
    private var isTrash: Bool { scope == .trash }
    private var canComplete: Bool { session.capabilities?.canComplete ?? true }
    private var canRestore: Bool { session.capabilities?.canRestore ?? true }

    var body: some View {
        SessionRowMenu(sessionID: session.id, isCompleted: isCompleted, isTrash: isTrash) {
            if let onSessions {
                Section {
                    Button(action: onSessions) { Label(SessionProjectCopy.Words(l10n).sessions, systemImage: "list.bullet") }
                }
            }
            if !isTrash {
                Button { model.requestRenameSession(session) } label: { Label(l10n.t(OrbitL10n.Sessions.listRename), systemImage: "pencil") }
                SessionRowAction.pin(session, in: model).menuItem
                if let onTag {
                    Button { onTag() } label: { Label(l10n.t(OrbitL10n.Sessions.tagTagsEllipsis), systemImage: "tag") }
                }
            }
            if isCompleted || isTrash {
                RowSwipeAction(title: l10n.t(OrbitL10n.Sessions.listMoveToOpen), systemImage: "tray.and.arrow.up", tint: .blue,
                               isEnabled: canRestore) { model.moveSessionToOpen(session.id) }.menuItem
            } else {
                RowSwipeAction(title: l10n.t(OrbitL10n.Sessions.listComplete),
                               systemImage: "checkmark.circle", tint: .green,
                               isEnabled: canComplete) {
                    model.sessionCompletionConfirmation = model.completeSession(session.id)
                }.menuItem
            }
            if !isTrash, let onMove,
               !(onSessions == nil && session.projectMembership != nil && session.projectMembership?.role != .coordinator) {
                Button(action: onMove) { Label(l10n.t(OrbitL10n.Sessions.folderMoveEllipsis), systemImage: "folder") }
            }
            Divider()
            if isTrash {
                RowSwipeAction(title: l10n.t(OrbitL10n.Sessions.listDeletePermanently), systemImage: "trash.slash", tint: .red,
                               role: .destructive) { model.requestPurgeSession(session.id) }.menuItem
            } else {
                RowSwipeAction(title: l10n.t(OrbitL10n.Sessions.listDelete), systemImage: "trash", tint: .red,
                               role: .destructive) { model.deleteSession(session.id) }.menuItem
            }
        }
    }

    @MainActor
    static func menuNodes(
        session: Session,
        model: AppModel,
        pick: SessionPick?,
        scope: SessionView? = nil,
        onTag: (() -> Void)? = nil,
        onMove: (() -> Void)? = nil,
        onSessions: (() -> Void)? = nil
    ) -> [OrbitMenuNode] {
        let l10n = model.l10n
        let isCompleted = scope == .completed || (scope == .all && session.effectiveLifecycleState == .completed)
        let isTrash = scope == .trash
        if let pick, pick.ids.contains(session.id) {
            return pickedNodes(pick, isCompleted: isCompleted, isTrash: isTrash, l10n: l10n)
        }
        let canComplete = session.capabilities?.canComplete ?? true
        let canRestore = session.capabilities?.canRestore ?? true
        let tagCount = session.tags?.count ?? 0
        var nodes: [OrbitMenuNode] = []
        if let onSessions {
            nodes.append(.section(header: nil, items: [
                .action(OrbitMenuAction(SessionProjectCopy.Words(l10n).sessions, systemImage: "list.bullet", action: onSessions))
            ]))
        }
        var main: [OrbitMenuNode] = []
        if !isTrash {
            main.append(.action(OrbitMenuAction(l10n.t(OrbitL10n.Sessions.listRename), systemImage: "pencil") {
                model.requestRenameSession(session)
            }))
            let pin = SessionRowAction.pin(session, in: model)
            main.append(.action(OrbitMenuAction(pin.title, systemImage: pin.systemImage, disabled: !pin.isEnabled, action: pin.perform)))
            if let onTag {
                main.append(.action(OrbitMenuAction(l10n.t(OrbitL10n.Sessions.tagTagsEllipsis), systemImage: "tag",
                                                    trailing: tagCount > 0 ? .text("\(tagCount)") : nil,
                                                    action: onTag)))
            }
        }
        if isCompleted || isTrash {
            main.append(.action(OrbitMenuAction(l10n.t(OrbitL10n.Sessions.listMoveToOpen), systemImage: "tray.and.arrow.up", disabled: !canRestore) {
                model.moveSessionToOpen(session.id)
            }))
        } else {
            main.append(.action(OrbitMenuAction(l10n.t(OrbitL10n.Sessions.listComplete),
                                                systemImage: "checkmark.circle", disabled: !canComplete) {
                model.sessionCompletionConfirmation = model.completeSession(session.id)
            }))
        }
        if !isTrash, let onMove,
           !(onSessions == nil && session.projectMembership != nil && session.projectMembership?.role != .coordinator) {
            main.append(.action(OrbitMenuAction(l10n.t(OrbitL10n.Sessions.folderMoveEllipsis), systemImage: "folder", action: onMove)))
        }
        nodes.append(.section(header: nil, items: main))
        if isTrash {
            nodes.append(.section(header: nil, items: [
                .action(OrbitMenuAction(l10n.t(OrbitL10n.Sessions.listDeletePermanently), systemImage: "trash.slash", role: .destructive) {
                    model.requestPurgeSession(session.id)
                })
            ]))
        } else {
            nodes.append(.section(header: nil, items: [
                .action(OrbitMenuAction(l10n.t(OrbitL10n.Sessions.listDelete), systemImage: "trash", role: .destructive) {
                    model.deleteSession(session.id)
                })
            ]))
        }
        return nodes
    }

    @MainActor
    private static func pickedNodes(_ pick: SessionPick, isCompleted: Bool, isTrash: Bool, l10n: OrbitL10n) -> [OrbitMenuNode] {
        let count: [String: OrbitL10n.Argument] = ["count": .number(pick.ids.count)]
        if isTrash {
            return [
                .action(OrbitMenuAction(l10n.t(OrbitL10n.Sessions.consolePickedOpen, count), systemImage: "tray.and.arrow.up") { pick.act(.restore) }),
                .divider,
                .action(OrbitMenuAction(l10n.t(OrbitL10n.Sessions.consolePickedDelete, count), systemImage: "trash.slash", role: .destructive) { pick.act(.purge) }),
            ]
        }
        let primary = isCompleted
            ? OrbitMenuAction(l10n.t(OrbitL10n.Sessions.consolePickedOpen, count), systemImage: "tray.and.arrow.up") { pick.act(.restore) }
            : OrbitMenuAction(l10n.t(OrbitL10n.Sessions.consolePickedComplete, count), systemImage: "checkmark.circle") { pick.act(.complete) }
        return [
            .action(primary),
            .divider,
            .action(OrbitMenuAction(l10n.t(OrbitL10n.Sessions.consolePickedTrash, count), systemImage: "trash", role: .destructive) { pick.act(.trash) }),
        ]
    }
}
#endif

/// Evaluates `SessionPick` lazily inside the context menu so Shift/⌘-clicking rows does not
/// invalidate every `SessionRow` in the list.
private struct SessionRowMenu<RowMenu: View>: View {
    @Environment(\.sessionPick) private var pick
    @Environment(\.l10n) private var l10n
    let sessionID: String
    let isCompleted: Bool
    let isTrash: Bool
    @ViewBuilder let rowMenu: () -> RowMenu

    var body: some View {
        // A picked row's menu acts on every picked row (`pickedMenu`); any other row's is its own.
        if let pick, pick.ids.contains(sessionID) {
            pickedMenu(pick)
        } else {
            rowMenu()
        }
    }

    @ViewBuilder private func pickedMenu(_ pick: SessionPick) -> some View {
        let count: [String: OrbitL10n.Argument] = ["count": .number(pick.ids.count)]
        if isTrash {
            Button { pick.act(.restore) } label: { Label(l10n.t(OrbitL10n.Sessions.consolePickedOpen, count), systemImage: "tray.and.arrow.up") }
            Divider()
            Button(role: .destructive) { pick.act(.purge) } label: {
                Label(l10n.t(OrbitL10n.Sessions.consolePickedDelete, count), systemImage: "trash.slash")
            }
        } else {
            if isCompleted {
                Button { pick.act(.restore) } label: { Label(l10n.t(OrbitL10n.Sessions.consolePickedOpen, count), systemImage: "tray.and.arrow.up") }
            } else {
                Button { pick.act(.complete) } label: { Label(l10n.t(OrbitL10n.Sessions.consolePickedComplete, count), systemImage: "checkmark.circle") }
            }
            Divider()
            Button(role: .destructive) { pick.act(.trash) } label: { Label(l10n.t(OrbitL10n.Sessions.consolePickedTrash, count), systemImage: "trash") }
        }
    }
}
