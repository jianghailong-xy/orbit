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

    private static let en = OrbitL10n(.en)
    private typealias S = OrbitL10n.Sessions
    public static var plan: String { en.t(S.approvalPlanConfirm) }
    public static var createTask: String { en.t(S.approvalCreateTaskConfirm) }
    public static var createConditionTask: String { en.t(OrbitL10n.Projects.conditionCreateTaskHeading) }
    public static func batch(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(S.approvalBatchConfirm, ["count": .number(count)])
    }
    public static func dag(_ listTitle: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(S.approvalDagConfirm, ["list": .text(listTitle)])
    }
    public static func createProject(_ title: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(S.approvalCreateProjectConfirm, ["title": .text(title)])
    }
    public static func blocker(_ projectTitle: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(S.approvalBlockerConfirm, ["project": .text(projectTitle.isEmpty ? l10n.t(S.approvalBlockerTheProject) : projectTitle)])
    }
    public static func skipCheck(_ taskTitle: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(S.approvalSkipConfirm, ["task": .text(taskTitle.isEmpty ? l10n.t(S.approvalSkipThisTask) : taskTitle)])
    }
    public static func delete(_ noun: String, _ name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let runner = noun == "runner"
        return l10n.t(runner ? S.approvalDeleteRunnerConfirm : S.approvalDeleteWorkspaceConfirm,
                      ["name": .text(name.isEmpty ? l10n.t(runner ? S.approvalThisRunner : S.approvalThisWorkspace) : name)])
    }
    public static func workspace(isCreate: Bool, _ name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(isCreate ? S.approvalWorkspaceCreateConfirm : S.approvalWorkspaceChangeConfirm,
               ["name": .text(name.isEmpty ? l10n.t(S.approvalThisWorkspace) : name)])
    }
    public static func provider(_ verb: ProviderWritePreview.Verb, _ name: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let key: String
        switch verb {
        case .add: key = name.isEmpty ? S.approvalProviderAddConfirm : S.approvalProviderAddNamedConfirm
        case .change: key = name.isEmpty ? S.approvalProviderChangeConfirm : S.approvalProviderChangeNamedConfirm
        case .delete: key = name.isEmpty ? S.approvalProviderDeleteConfirm : S.approvalProviderDeleteNamedConfirm
        }
        return name.isEmpty ? l10n.t(key) : l10n.t(key, ["name": .text(name)])
    }

    public static var approve: String { en.t(S.approvalApprove) }
    public static var alwaysAllow: String { en.t(S.approvalAlwaysAllow) }
    public static var alwaysAllowRemembers: String { en.t(S.approvalAlwaysAllowRemembers) }
    public static var reject: String { en.t(S.approvalReject) }
    public static var chat: String { en.t(S.approvalChatEmoji) }
    public static var edgesWritten: String { en.t(S.approvalDagEdgesWritten) }
    public static var alreadySo: String { en.t(S.approvalDagAlreadySo) }
    public static var changesState: String { en.t(S.approvalDagChanges) }

    // MARK: a batch

    /// A batch states how many start even when none do; a single create does not (`withZeroStarting`).
    public static func impact(_ p: BatchApprovalPreview, withZeroStarting: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> [DesktopImpact] {
        let rows = ApprovalWords(l10n).impactRows(p).map { row in
            DesktopImpact(tone: row.kind == .starting ? .run : row.kind == .cannotRun ? .block : .plain, text: row.text)
        }
        guard withZeroStarting, p.startingNow == 0 else { return rows }
        return [DesktopImpact(tone: .plain, text: l10n.t(S.approvalImpactStarting, ["count": .number(0)]))] + rows
    }

    /// Where the batch lands. Nothing without a list, as on web.
    public static func batchLands(_ p: BatchApprovalPreview, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard !p.lists.isEmpty else { return nil }
        let lists = l10n.t(S.approvalBatchInto, ["lists": .text(p.lists.joined(separator: ", "))])
        let edges = p.edges > 0 ? " · " + l10n.t(S.approvalBatchEdges, ["count": .number(p.edges)]) : ""
        return lists + edges
    }

    public static func batchCaption(_ p: BatchApprovalPreview, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let shape = ApprovalWords(l10n).shape(p.tasks) else { return l10n.t(S.approvalBatchTasks) }
        return l10n.t(S.approvalBatchTasksShape, ["shape": .text(shape)])
    }

    public static func waitsOn(_ task: BatchPreviewTask, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let count = (task.dependsOnRefs?.count ?? 0) + (task.dependsOnTaskIds?.count ?? 0)
        return count > 0 ? l10n.t(S.approvalBatchWaitsOn, ["count": .number(count)]) : nil
    }

    public static func waitsOutside(_ tasks: [BatchPreviewTask], l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        let count = tasks.filter { !($0.dependsOnTaskIds ?? []).isEmpty }.count
        return count > 0 ? l10n.t(S.approvalBatchWaitsOutside, ["count": .number(count)]) : nil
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

    public static func impact(_ p: DagApprovalPreview, l10n: OrbitL10n = OrbitL10n(.en)) -> [DesktopImpact] {
        if !p.cycle.isEmpty { return ApprovalWords(l10n).impactLines(p).map { DesktopImpact(tone: .block, text: $0) } }
        let counts: [(String, Int, DesktopImpact.Tone)] = [
            (S.approvalDagRunnable, p.becomingRunnable, .run),
            (S.approvalDagStops, p.becomingBlocked, .block),
            (S.approvalDagManual, p.becomingManual, .plain),
        ]
        let pills = counts.filter { $0.1 > 0 }.map { key, count, tone in
            DesktopImpact(tone: tone, text: l10n.t(key, ["count": .number(count)]))
        }
        return pills.isEmpty ? [DesktopImpact(tone: .plain, text: l10n.t(S.approvalDagNoChange))] : pills
    }
}
