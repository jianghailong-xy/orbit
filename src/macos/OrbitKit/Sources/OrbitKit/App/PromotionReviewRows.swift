import Foundation

/// The merge review's rows as the browser's card words them (`ProjectPromotionCard.tsx`: `ReadyRows`,
/// `MergingRows`, `BlockedRows`, `MergedRows`), for the Mac's review window. The phone keeps the
/// one-line rows of `PromotionCards`.
public enum PromotionReviewRows {
    public enum Face: Equatable, Sendable { case plain, mono, ok, bad, warn }

    public struct Run: Equatable, Sendable {
        public let text: String
        public let face: Face
        public init(_ text: String, _ face: Face = .plain) {
            self.text = text
            self.face = face
        }
    }

    public struct Row: Equatable, Sendable {
        public let label: String
        public let runs: [Run]
        /// Named one per line under the sentence: the tasks, the blockers.
        public let bullets: [String]
        /// A mark turns before the value while a runner works on it.
        public let spins: Bool

        public init(_ label: String, _ runs: [Run], bullets: [String] = [], spins: Bool = false) {
            self.label = label
            self.runs = runs
            self.bullets = bullets
            self.spins = spins
        }

        public var value: String { runs.map(\.text).joined() }
    }

    public static func rows(_ view: ProjectPromotionView, item: ProjectOpenItemRow? = nil,
                            landings: [ProjectLandTask] = [], criteriaMet: (met: Int, total: Int)? = nil,
                            blockers: [ProjectBlocker] = [], now: Date = Date()) -> [Row] {
        switch PromotionCards.stage(view) {
        case .askingYou: return ready(view, criteriaMet: criteriaMet, blockers: blockers, now: now)
        case .merging: return merging(view, now: now)
        case .blocked: return blocked(view, item: item, landings: landings, now: now)
        case .merged: return merged(view, now: now)
        case .none: return []
        }
    }

    // MARK: A — it asks

    private static func ready(_ view: ProjectPromotionView, criteriaMet: (met: Int, total: Int)?,
                              blockers: [ProjectBlocker], now: Date) -> [Row] {
        let into = RunSettings.mainBranchName(view.upstreamRef)
        var rows = [
            Row("Branch", [Run(PromotionCards.shortRef(view.sourceRef), .mono)]
                + (view.commitsAhead.map { [Run(" · \(plural($0, "commit")) ahead of \(into)")] } ?? [])),
            Row("Tasks", [Run(PromotionCards.tasksLine(view))], bullets: view.tasks.map(\.title)),
            Row("Checks", view.checks.isEmpty
                ? [Run("No check is configured — nothing ran on the combined tree")]
                : [Run("✓ Passed on the combined tree", .ok)] + view.checks.flatMap(checkLine)),
        ]
        var upstream: [Run] = []
        if let synced = view.upstream?.syncedAt.flatMap({ RelativeTime.ago($0, now: now) }) {
            upstream = [Run("synced \(synced) · ")]
        } else if let checked = view.upstreamShaChecked {
            upstream = [Run("checked against "), Run(short(checked), .mono), Run(" · ")]
        }
        rows.append(Row(into, upstream + [view.conflicts.isEmpty
            ? Run("no conflicts", .ok) : Run("\(plural(view.conflicts.count, "file")) conflict", .bad)]))
        if let met = criteriaMet, let line = PromotionCards.criteriaLine(met: met.met, of: met.total) {
            rows.append(Row("Criteria", [Run(line)]))
        }
        // The blockers a person still has to decide, on the tasks this merge would bring in.
        let brought = Set(view.taskIds)
        let open = blockers.filter { blocker in
            blocker.owner == "USER" && blocker.subjectType == "TASK"
                && blocker.subjectId.map(brought.contains) == true
        }
        if !open.isEmpty {
            rows.append(Row("Blockers", [Run("\(plural(open.count, "blocker")) open on the tasks this brings in", .warn),
                                         Run(" — merging decides them too")],
                            bullets: open.map {
                                [ProjectPage.blockerHeadline($0).title, $0.subjectTitle ?? ""]
                                    .filter { !$0.isEmpty }.joined(separator: " · ")
                            }))
        }
        var lands: [Run] = view.landsTreeSha.map { [Run("exactly the tested tree "), Run(short($0), .mono), Run(" · ")] } ?? []
        lands.append(Run(view.landsAs == "MERGE_COMMIT" ? "as a merge commit" : "by fast-forward"))
        if let files = view.filesChanged { lands.append(Run(" · \(plural(files, "file"))")) }
        rows.append(Row("Lands", lands))
        return rows
    }

    // MARK: B — it is landing

    private static func merging(_ view: ProjectPromotionView, now: Date) -> [Row] {
        let running = view.execution?.state == "RUNNING"
        var status = PromotionCards.mergingStatusLine(view)
        if running, view.execution?.phase == "CHECK" {
            let into = RunSettings.mainBranchName(view.upstreamRef)
            let moved = view.recheck?.upstreamMovedBy.map { " \(plural($0, "commit"))" } ?? ""
            status = (view.state == .rechecking ? "\(into) moved\(moved) since the check — " : "") + "re-checking the combined tree"
            if let began = (view.recheck?.startedAt ?? view.recheckedAt).flatMap(RelativeTime.parse) {
                let typical = view.recheck?.typicalMs.map { " of ~\(RelativeTime.span(Double($0) / 1_000))" }
                status += " (\(RelativeTime.span(now.timeIntervalSince(began)))\(typical ?? " so far"))"
            }
        }
        return [Row("Status", [Run(status)], spins: running), Row("You", [Run(PromotionCards.nothingToDo)])]
    }

    // MARK: D — it cannot merge yet

    private static func blocked(_ view: ProjectPromotionView, item: ProjectOpenItemRow?,
                                landings: [ProjectLandTask], now: Date) -> [Row] {
        let source = PromotionCards.shortRef(view.sourceRef)
        let into = RunSettings.mainBranchName(view.upstreamRef)
        let failed = view.checks.filter { !$0.passed }
        let why: [Run]
        if view.blockedReason == "ALREADY_LANDED" {
            why = [Run("Nothing to merge — \(source) is already on \(into)", .bad)]
        } else if view.blockedReason == "ERROR" {
            why = [Run("The merge stopped on an error — no check failed", .bad)]
        } else if !view.conflicts.isEmpty {
            why = [Run("\(plural(view.conflicts.count, "file")) conflict", .bad), Run(" with \(into) after syncing: ")]
                + view.conflicts.enumerated().flatMap { index, path in
                    (index > 0 ? [Run(", ")] : []) + [Run(path, .mono)]
                }
        } else if !failed.isEmpty {
            why = [Run("Checks failed on the combined tree", .bad)] + failed.flatMap(checkLine)
        } else {
            why = [Run("The combined tree could not be built on \(into)", .bad)]
        }
        var rows = [Row("Why", why)]
        if let inFront = PromotionCards.blockedByLine(view, landings: landings) {
            rows.append(Row(PromotionCards.blockedByLabel, [Run(inFront)]))
        }
        var then = "checks re-run and this card comes back as “Merge \(source) into \(into)?”"
        let left = item?.escalateAt.flatMap(RelativeTime.parse).map { $0.timeIntervalSince(now) }
        if let left, left > 0 {
            then += " · goes to you if untouched for \(RelativeTime.span(left))"
        } else if item?.assignee == .coordinator {
            then += " · goes to you when it runs out of time"
        }
        rows.append(Row("Then", [Run(then)]))
        return rows
    }

    // MARK: C — it merged

    private static func merged(_ view: ProjectPromotionView, now: Date) -> [Row] {
        guard let merged = view.merged else { return [] }
        let source = PromotionCards.shortRef(view.sourceRef)
        let who = merged.automatic == true ? PromotionCards.byOrbit : "by you"
        let when = RelativeTime.ago(merged.at, now: now).map { " · \($0)" } ?? ""
        var rows = [Row("Commit", [Run(short(merged.sha), .mono), Run(" · merge of \(source) · \(who)\(when)")]),
                    Row(PromotionCards.nowOnLabel(view), [Run(PromotionCards.nowOnMainLine(view))],
                        bullets: view.tasks.map(\.title))]
        if let undo = PromotionCards.revertLine(view) { rows.append(Row("Undo", [Run(undo, .mono)])) }
        rows.append(Row("Next", [Run("\(source) keeps going")]))
        return rows
    }

    private static func checkLine(_ check: IntegrationCheckResult) -> [Run] {
        [Run(" · "), Run(check.command, .mono), Run(" · \(ExceptionCards.checkDuration(check.durationMs ?? 0))")]
    }

    private static func short(_ sha: String) -> String { String(sha.prefix(7)) }
    private static func plural(_ n: Int, _ noun: String) -> String { "\(n) \(noun)\(n == 1 ? "" : "s")" }
}
