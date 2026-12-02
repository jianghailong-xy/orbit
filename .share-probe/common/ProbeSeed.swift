import Foundation
import OrbitKit

// TEMPORARY evidence probe (never merged). The snapshot the app would write for one workspace: two sessions the
// person sent in, and agent-run sessions — one of them busier than either — that only moved by activity.
enum ProbePage {
    /// `-probe.page sessions` opens on the All sessions page (board panel D); anything else on the sheet (panel A).
    static var initial: SharePage? {
        UserDefaults.standard.string(forKey: "probe.page") == "sessions" ? .sessions : nil
    }
}

enum ProbeSeed {
    static func container() -> URL {
        let dir = FileManager.default.temporaryDirectory.appendingPathComponent("share-probe-\(UUID().uuidString)")
        try? FileManager.default.createDirectory(at: dir, withIntermediateDirectories: true)
        let now = Date()
        let ago = { (minutes: Double) in now.addingTimeInterval(-minutes * 60) }
        let ws = "orbit-ws01"
        let row = { (id: String, title: String, active: Double, sent: Double?) in
            RecentSessionsSnapshot.Row(id: id, title: title, workspaceId: ws, workspaceName: ws,
                                       updatedAt: ago(active), ownerLastSentAt: sent.map(ago))
        }
        let snapshot = RecentSessionsSnapshot(
            sessions: [
                row("c1", "Coordinator: Orbit Cloud sandboxes v1", 2, nil),
                row("s1", "Task: Runner shells, process control, sockets", 30, 40),
                row("t1", "Task: OrbitKit: repoint the owner's-Start path", 41, nil),
                row("s2", "Task: Windows register/unregister with a local runner", 65, 120),
                row("t2", "Task: Native apps answer the missing git identity", 47, nil),
                row("t3", "Task: S7: lab runs of gapless deploys that change ports", 51, nil),
                row("j1", "Judgment: Orbit Cloud sandboxes v1", 60, nil),
            ],
            workspaces: [.init(id: ws, name: ws), .init(id: "orbit-ws04", name: "orbit-ws04"),
                         .init(id: "orbit-ws05", name: "orbit-ws05", offline: true)])
        try? RecentSessionsSnapshotStore(root: dir).save(snapshot)
        return dir
    }

    static func shared() -> [NSItemProvider] { [NSItemProvider(object: URL(string: "https://orbit.dev/notes/share-sheet")! as NSURL)] }
}
