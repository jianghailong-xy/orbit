import Foundation

/// The active task counts carried by session list rows and their control summaries.
public struct SessionCreatedTasksActive: Codable, Equatable, Sendable {
    public let running: Int
    public let queued: Int
    /// The Tasks strip's tallies (docs/mocks/session-row-task-progress), which the badge draws as a
    /// progress ring (`progress`). Optional and omitted by older control planes.
    public let done: Int?
    public let failed: Int?
    public let total: Int?

    public init(running: Int, queued: Int, done: Int? = nil, failed: Int? = nil, total: Int? = nil) {
        self.running = running
        self.queued = queued
        self.done = done
        self.failed = failed
        self.total = total
    }

    public var count: Int { running + queued }

    /// What the badge draws as progress (docs/mocks/session-row-task-progress, the owner's choices
    /// 2026-11-29): `done` of `total`, the Tasks strip's tallies, with `failed` and the tasks in
    /// flight (running and queued) as the ring's other arcs. Nil when nothing is in flight and
    /// nothing is left open (the badge is not drawn), or from a control plane that sends no tallies,
    /// which draws the in-flight count instead.
    public var progress: SessionCreatedTasksProgress? {
        guard let total = total else { return nil }
        let inFlight = count
        let done = self.done ?? 0
        let failed = self.failed ?? 0
        // With nothing in flight the ring still shows while a task is open
        // (docs/mocks/session-row-task-idle, choice A), and goes once every task has finished,
        // failures included (D3). The server sends no such row; this is the rule.
        if inFlight == 0 && total - done - failed <= 0 { return nil }
        // The tallies and the in-flight count are two reads; never draw more arcs than the ring holds.
        return SessionCreatedTasksProgress(done: done, failed: failed, inFlight: inFlight,
                                           total: max(total, done + failed + inFlight))
    }

    /// The row badge's accessibility and hover text for the checkbox badge, matching the web's
    /// sessionCreatedTasksTip.
    public var tip: String {
        if running > 0 {
            let runningText = "\(running) \(running == 1 ? "task" : "tasks") running"
            return queued > 0 ? runningText + SessionCreatedTasksCopy.separator + "\(queued) queued" : runningText
        }
        if queued > 0 {
            return "\(queued) \(queued == 1 ? "task" : "tasks") queued"
        }
        return ""
    }

    /// The progress tip, matching the web's sessionCreatedTasksProgressTip: `1 of 2 tasks done`,
    /// then `N running`, `N queued`, `N open` (not started, or started and not running now) and
    /// `N failed`, leaving out what is none.
    public var progressTip: String {
        guard let p = progress else { return tip }
        var parts = ["\(p.done) of \(p.total) \(p.total == 1 ? "task" : "tasks") done"]
        if running > 0 { parts.append("\(running) running") }
        if queued > 0 { parts.append("\(queued) queued") }
        let open = p.total - p.done - p.failed - p.inFlight
        if open > 0 { parts.append("\(open) open") }
        if p.failed > 0 { parts.append("\(p.failed) failed") }
        return parts.joined(separator: SessionCreatedTasksCopy.separator)
    }

    /// Whether the badge's flow segment animates (docs/mocks/session-row-task-motion, option A): the
    /// badge is a ring (a progress from the tallies), at least one task is running, the user has not
    /// asked for reduced motion, and the list is the page showing (live cues on). A queued-only or
    /// idle batch stays still, as does the checkbox badge an older control plane draws.
    public func animatesFlow(reduceMotion: Bool, liveCues: Bool) -> Bool {
        progress != nil && running > 0 && !reduceMotion && liveCues
    }
}

/// The ring's four numbers, as the web's `sessionCreatedTasksProgress` spells them.
public struct SessionCreatedTasksProgress: Equatable, Sendable {
    public let done: Int
    public let failed: Int
    public let inFlight: Int
    public let total: Int
}

// `GET /api/sessions/:id/created-tasks?limit=`: what the "Tasks created here" card above a session's
// composer is drawn from. Mirrors `@orbit/shared`'s `sessionCreatedTasks.ts`; every id is the
// base62 public id.
//
// A row is not quite a task: a task the session created that another one took over is drawn as the
// end of that chain, with `replaces` naming the task the session created, and several of them taken
// over by one successor are one row. The server has already done that and already put the rows in
// the card's order — this client draws them as they come. Every count counts rows, which is what
// keeps the pills and the sentence in agreement.

/// The session's created tasks as the card draws them.
public struct SessionCreatedTasks: Codable, Equatable, Sendable {
    /// `{ id, title }`: the task a row's task took over, or a project the rows belong to.
    public struct Named: Codable, Equatable, Sendable, Identifiable {
        public let id: String
        public let title: String
    }

    /// Every row, whatever `limit` was.
    public let total: Int
    /// Rows whose `running` is true.
    public let running: Int
    /// Rows whose status is FAILED.
    public let failed: Int
    /// Rows whose status is DONE.
    public let done: Int
    /// The first `limit` rows, as the Agents list orders its runs: the running ones first, then
    /// every other row newest first, whatever its status.
    public let items: [SessionCreatedTaskRow]
    /// The projects `items` belong to, each once, in the order `items` first names them.
    public let projects: [Named]
}

/// One row of the card.
public struct SessionCreatedTaskRow: Codable, Equatable, Sendable, Identifiable {
    /// The task the row draws: the one the session created, or the end of its supersession chain.
    public let id: String
    public let title: String
    /// The task's status as the wire spells it (`TaskStatus`'s raw values). Kept as the string so a
    /// status this build has no case for is drawn under its own name instead of costing the card.
    public let status: String
    /// The task list's live overlays: a RUNNING session on it, or a PENDING one with none running.
    public let running: Bool
    public let queued: Bool
    public let createdAt: String
    public let projectId: String?
    /// The task this session created that the row's task took over; nil when the row IS that task.
    public let replaces: SessionCreatedTasks.Named?
}

extension SessionCreatedTaskRow {
    /// The row's pill, in the task list's own words: a live run outranks the lifecycle
    /// (`TaskListLogic.pill`), so one task reads the same word here as on the Tasks page.
    public var pill: TaskPill {
        TaskListLogic.overlayPill(running: running, queued: queued)
            ?? ReferencedTaskNote.pill(status: status)
    }
}

extension SessionCreatedTasks {
    /// Whether any row is running or queued — while one is, the card reads again every 15s.
    public var hasLiveRows: Bool {
        running > 0 || items.contains { $0.running || $0.queued }
    }

    /// Whether this answer draws `taskID`: as a row's task, or as the task a row replaces. Either
    /// spelling of the id matches.
    public func draws(taskID: String) -> Bool {
        let key = PublicID.storageKey(taskID)
        return items.contains { row in
            PublicID.storageKey(row.id) == key
                || row.replaces.map { PublicID.storageKey($0.id) == key } == true
        }
    }
}
