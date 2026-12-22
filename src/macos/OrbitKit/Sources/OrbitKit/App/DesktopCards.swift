import Foundation

// What web's desktop card says and draws where the phone's card differs, for the Mac to draw the
// same card: its headings, its consequence pills and the picture of a batch. Web is the source
// (`ApprovalPanel.tsx`, `lib/batchGraph.ts`); `DesktopCardsParityTests` holds the words to it.

/// One consequence pill of web's `.dag-impact`: green for work that starts, amber for work that
/// stops or cannot run, quiet for the rest.
public struct DesktopImpact: Equatable, Sendable, Identifiable {
    public enum Tone: Equatable, Sendable { case plain, run, block }
    public let tone: Tone
    public let text: String
    public var id: String { text }
}

public enum DesktopCards {
    /// Six rule chips under Always allow, then "+N more" (web's `MAX_SHOWN_RULES`).
    public static let maxShownRules = 6

    // MARK: headings (the card's own name in them, whole, so no row under them repeats it)

    public static let plan = "📋 Confirm: exit plan mode and proceed with this plan?"
    public static let createTask = "📝 Confirm: create 1 task?"
    public static let createConditionTask = "📝 Confirm: create 1 task that starts on a condition?"
    public static func batch(_ count: Int) -> String { "🧩 Confirm: create \(count) task\(count == 1 ? "" : "s")?" }
    public static func dag(_ listTitle: String) -> String { "🔗 Confirm: restructure dependencies in \(listTitle)?" }
    public static func createProject(_ title: String) -> String { "📁 Confirm: create project “\(title)”?" }
    public static func blocker(_ projectTitle: String) -> String {
        "🚧 Confirm: this no longer blocks \(projectTitle.isEmpty ? "the project" : projectTitle)?"
    }
    public static func skipCheck(_ taskTitle: String) -> String {
        "⏭ Confirm: land \(taskTitle.isEmpty ? "this task" : taskTitle) without the merge check?"
    }
    public static func delete(_ noun: String, _ name: String) -> String {
        "🗑 Confirm: delete \(noun) “\(name.isEmpty ? "this \(noun)" : name)”?"
    }
    public static func workspace(isCreate: Bool, _ name: String) -> String {
        "⚙️ Confirm: \(isCreate ? "create" : "change") workspace “\(name.isEmpty ? "this workspace" : name)”?"
    }
    public static func provider(_ verb: ProviderWritePreview.Verb, _ name: String) -> String {
        "🔌 Confirm: \(verb.desktopWord) provider\(name.isEmpty ? "" : " “\(name)”")?"
    }

    // MARK: buttons

    public static let approve = "Approve"
    public static let alwaysAllow = "Always allow"
    public static let alwaysAllowRemembers = "Always allow remembers:"
    public static let reject = "Reject"
    public static let chat = "💬 Chat about this"

    // MARK: captions

    public static let edgesWritten = "Edges written"
    public static let alreadySo = "already so"
    public static let changesState = "Tasks that change state as a result"

    // MARK: a batch

    /// A batch states how many start even when none do; a single create does not (`withZeroStarting`).
    public static func impact(_ p: BatchApprovalPreview, withZeroStarting: Bool) -> [DesktopImpact] {
        let rows = Approvals.batchImpactRows(p).map { row in
            DesktopImpact(tone: row.kind == .starting ? .run : row.kind == .cannotRun ? .block : .plain, text: row.text)
        }
        guard withZeroStarting, p.startingNow == 0 else { return rows }
        return [DesktopImpact(tone: .plain, text: "0 start running within the minute")] + rows
    }

    /// Where the batch lands. Nothing without a list, as on web.
    public static func batchLands(_ p: BatchApprovalPreview) -> String? {
        guard !p.lists.isEmpty else { return nil }
        let edges = p.edges > 0 ? " · \(p.edges) dependency edge\(p.edges == 1 ? "" : "s")" : ""
        return "into \(p.lists.joined(separator: ", "))\(edges)"
    }

    /// The caption over the picture or the titles: the shape, in words.
    public static func batchCaption(_ p: BatchApprovalPreview) -> String {
        let shape = Approvals.describeBatchShape(p.tasks)
        return shape.isEmpty ? "Tasks" : "Tasks — \(shape)"
    }

    /// "waits on 2" beside a title, or nil for a task that waits on nothing.
    public static func waitsOn(_ task: BatchPreviewTask) -> String? {
        let count = (task.dependsOnRefs?.count ?? 0) + (task.dependsOnTaskIds?.count ?? 0)
        return count > 0 ? "waits on \(count)" : nil
    }

    /// The tasks waiting on something no card can draw, said under the picture.
    public static func waitsOutside(_ tasks: [BatchPreviewTask]) -> String? {
        let count = tasks.filter { !($0.dependsOnTaskIds ?? []).isEmpty }.count
        guard count > 0 else { return nil }
        return count == 1 ? "1 waits on a task outside this batch" : "\(count) wait on tasks outside this batch"
    }

    /// The batch as the project page's canvas draws it (web's `batchPreviewGraph`), or nil with no
    /// edge inside it: a row of unrelated marks is a worse list than a list.
    public static func batchGraph(_ tasks: [BatchPreviewTask]) -> ProjectDependencyGraph? {
        let ids = tasks.enumerated().map { i, task in
            task.ref.flatMap { $0.isEmpty ? nil : $0 } ?? "#\(i + 1)"
        }
        var edges: [ProjectGraphEdge] = []
        for (i, task) in tasks.enumerated() {
            for ref in task.dependsOnRefs ?? [] where ref != ids[i] && ids.contains(ref) {
                edges.append(ProjectGraphEdge(sourceMarkId: ref, targetMarkId: ids[i]))
            }
        }
        guard !edges.isEmpty else { return nil }
        let layers = Approvals.batchLayers(tasks)
        let marks = tasks.enumerated().map { i, task in
            ProjectGraphMark(kind: .task, id: ids[i], title: task.title, taskId: ids[i], status: "OPEN",
                             workState: layers[i] == 0 && (task.dependsOnTaskIds ?? []).isEmpty ? "READY" : "BLOCKED")
        }
        return ProjectDependencyGraph(marks: marks, edges: edges)
    }

    // MARK: a restructure

    public static func impact(_ p: DagApprovalPreview) -> [DesktopImpact] {
        if !p.cycle.isEmpty { return Approvals.dagImpactLines(p).map { DesktopImpact(tone: .block, text: $0) } }
        var pills: [DesktopImpact] = []
        if p.becomingRunnable > 0 {
            pills.append(DesktopImpact(tone: .run, text: "\(p.becomingRunnable) task\(p.becomingRunnable == 1 ? "" : "s") become runnable — these start on the next sweep"))
        }
        if p.becomingBlocked > 0 {
            pills.append(DesktopImpact(tone: .block, text: "\(p.becomingBlocked) task\(p.becomingBlocked == 1 ? " stops" : "s stop") being runnable"))
        }
        if p.becomingManual > 0 {
            let one = p.becomingManual == 1
            pills.append(DesktopImpact(tone: .plain, text: "\(p.becomingManual) stop\(one ? "s" : "") waiting, but now need\(one ? "s" : "") a manual start"))
        }
        return pills.isEmpty
            ? [DesktopImpact(tone: .plain, text: "No task changes state — this only rewrites edges")] : pills
    }
}

private extension ProviderWritePreview.Verb {
    var desktopWord: String {
        switch self {
        case .add: return "add"
        case .change: return "change"
        case .delete: return "delete"
        }
    }
}
