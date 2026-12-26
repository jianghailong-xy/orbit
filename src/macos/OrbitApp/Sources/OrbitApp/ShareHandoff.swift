import Foundation
import OrbitKit

/// Which share entry the app is to claim: one a notification named, or the newest one younger than
/// `ShareInbox.openWindow` (Orbit opened any other way soon after a share).
enum PendingShareClaim: Equatable {
    case entry(String)
    case newest
}

/// Share to Orbit, the app's half (docs/share-to-orbit-design.md §3.1, board 1 panel 4). The Share
/// Extension leaves an inbox entry in the App Group; the app claims it, opens the session it names
/// (or a new-session draft), stages each item through the composer's own `attachFile`, puts the
/// short text in the composer, and deletes the entry. Nothing is sent: the person sends.
///
/// Without the App Group entitlement (`ShareAppGroup.container()` nil — a `swift run` macOS app, an
/// unsigned build) every call here is a no-op. On macOS the extension opens the app with the
/// `orbit-session://<id>?share=<entry>` link itself (§3.3), so no notification is involved.
extension AppModel {
    private var shareContainer: URL? { ShareAppGroup.container() }

    // MARK: the picker's snapshot

    /// Writes the extension's snapshot of the Open list, if it changed. Called whenever the server
    /// answers the list, and when the person opens another workspace. The workspace they last opened
    /// (`selectedAgentID`, remembered across launches and while another section is in front) goes
    /// first: it is where the share sheet's New session starts. Each workspace says whether its
    /// machine is known to be offline.
    func writeShareSnapshot() {
        guard let root = shareContainer else { return }
        let ordered = orderedAgents
        let first = ordered.contains(where: { $0.id == selectedAgentID }) ? selectedAgentID : currentAgentID
        let workspaces = (ordered.filter { $0.id == first } + ordered.filter { $0.id != first })
            .map { RecentSessionsSnapshot.Workspace(id: $0.id, name: $0.name,
                                                    offline: agents?.runnerIsOffline($0.runnerId) ?? false) }
        let currentSessions = sessions
        let language = resolvedUiLanguage
        let previous = lastShareSnapshot
        shareSnapshotTask?.cancel()
        // Coalesce startup bursts (launch snapshot, workspace load, first Open fetch) and run the
        // recency sort, JSON encode and atomic file write off the main thread.
        shareSnapshotTask = Task.detached(priority: .utility) { [weak self] in
            try? await Task.sleep(nanoseconds: 250_000_000)
            guard !Task.isCancelled else { return }
            let snapshot = RecentSessionsSnapshot.from(sessions: currentSessions, workspaces: workspaces, uiLanguage: language)
            guard snapshot != previous else { return }
            try? RecentSessionsSnapshotStore(root: root).save(snapshot)
            await MainActor.run { [weak self] in
                guard !Task.isCancelled, let self else { return }
                self.lastShareSnapshot = snapshot
            }
        }
    }

    /// Sign-out: the extension then says "Sign in to Orbit first".
    func removeShareSnapshot() {
        shareSnapshotTask?.cancel()
        shareSnapshotTask = nil
        lastShareSnapshot = nil
        pendingShareClaim = nil
        guard let root = shareContainer else { return }
        RecentSessionsSnapshotStore(root: root).remove()
    }

    func shareListLoaded() {
        writeShareSnapshot()
        drainShareClaim()
    }

    // MARK: claiming

    /// The app came to the front (a launch included): sweep entries older than a day on launch,
    /// and route to the newest one if it is younger than ten minutes. Runs the App Group directory
    /// sweep and inbox scan off the main thread on launch so startup doesn't stall before first frame.
    func noticeSharedItems(launching: Bool) {
        guard let root = shareContainer else { return }
        let inbox = ShareInbox(root: root)
        if launching {
            Task.detached(priority: .utility) { [weak self] in
                inbox.sweep()
                let hasPending = inbox.entryForOpen() != nil
                guard hasPending else { return }
                await MainActor.run { [weak self] in
                    guard let self else { return }
                    if self.pendingShareClaim == nil { self.pendingShareClaim = .newest }
                    self.drainShareClaim()
                }
            }
            return
        }
        guard inbox.entryForOpen() != nil else { return }
        if pendingShareClaim == nil { pendingShareClaim = .newest }
        drainShareClaim()
    }

    /// The notification's tap: that entry, whatever its age.
    func requestShareClaim(entryID: String) {
        pendingShareClaim = .entry(entryID)
        drainShareClaim()
    }

    /// Claims and stages the pending entry once signed in with a loaded list — the list is what says
    /// whether the chosen session is still there — and once a cold launch has landed, so the launch's
    /// own landing does not replace the session this opens.
    func drainShareClaim() {
        guard let pending = pendingShareClaim, signedIn, openListLoaded, !launchLandingPending,
              consoleRegistry != nil, let root = shareContainer else { return }
        pendingShareClaim = nil
        let inbox = ShareInbox(root: root)
        let id: String?
        switch pending {
        case .entry(let entryID): id = entryID
        case .newest: id = inbox.entryForOpen()?.id
        }
        guard let id, let claimed = inbox.claim(id: id) else { return }
        stage(claimed, inbox: inbox)
    }

    private func stage(_ claimed: ClaimedShareEntry, inbox: ShareInbox) {
        switch claimed.entry.target {
        case .session(let raw):
            let key = PublicID.storageKey(raw)
            if let listed = sessions.first(where: { PublicID.storageKey($0.id) == key })?.id {
                // The console the route opens is keyed by the public spelling `route` uses.
                let id = PublicID.toPublic(listed)
                route(to: .session(id))
                guard let console = consoleRegistry?.model(for: id, agentID: agentID(for: id)) else { return }
                fill(console, from: claimed, inbox: inbox, gone: false)
            } else {
                // Deleted or ended since the share: a draft in its workspace, and a toast saying why.
                let workspace = shareWorkspace(ofSession: raw) ?? currentAgentID
                guard let workspace else { return }
                openNewSession(inWorkspace: workspace) { [weak self] console in
                    self?.fill(console, from: claimed, inbox: inbox, gone: true)
                }
            }
        case .newSession(let workspace):
            openNewSession(inWorkspace: workspace) { [weak self] console in
                self?.fill(console, from: claimed, inbox: inbox, gone: false)
            }
        }
    }

    /// The workspace a session was in, as the snapshot the picker chose it from recorded it.
    private func shareWorkspace(ofSession id: String) -> String? {
        let row = lastShareSnapshot?.sessions.first { PublicID.storageKey($0.id) == PublicID.storageKey(id) }
        return row?.workspaceId
    }

    /// Stages each item as a composer chip, appends the text, says how many, then deletes the
    /// entry. `attachFile` reads each copy before it returns, so the entry can go once all are in.
    private func fill(_ console: ConsoleModel, from claimed: ClaimedShareEntry, inbox: ShareInbox, gone: Bool) {
        Task { @MainActor [weak self] in
            for (item, url) in zip(claimed.entry.items, claimed.itemURLs) {
                await console.attachFile(url: url, name: item.name)
            }
            if let note = claimed.entry.note, !note.isEmpty {
                console.composerText = SharedText.appending(note, to: console.composerText)
            }
            inbox.delete(claimed)
            let count = claimed.entry.items.count
            let l10n = self?.l10n ?? OrbitL10n(.en)
            let message = gone ? l10n.t(OrbitL10n.Common.shareTargetGone)
                : (count == 0 ? l10n.t(OrbitL10n.Common.shareTextAdded) : ShareCopy.filesAdded(count, l10n: l10n))
            self?.showToast(message)
        }
    }
}
