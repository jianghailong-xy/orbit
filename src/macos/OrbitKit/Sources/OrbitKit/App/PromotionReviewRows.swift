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

    private typealias P = OrbitL10n.Projects
    private typealias S = OrbitL10n.Sessions

    public static func rows(_ view: ProjectPromotionView, item: ProjectOpenItemRow? = nil,
                            landings: [ProjectLandTask] = [], criteriaMet: (met: Int, total: Int)? = nil,
                            blockers: [ProjectBlocker] = [], now: Date = Date(),
                            l10n: OrbitL10n = OrbitL10n(.en)) -> [Row] {
        switch PromotionCards.stage(view) {
        case .askingYou: return ready(view, criteriaMet: criteriaMet, blockers: blockers, now: now, l10n: l10n)
        case .merging: return merging(view, now: now, l10n: l10n)
        case .blocked: return blocked(view, item: item, landings: landings, now: now, l10n: l10n)
        case .merged: return merged(view, now: now, l10n: l10n)
        case .none: return []
        }
    }

    // MARK: A — it asks

    private static func ready(_ view: ProjectPromotionView, criteriaMet: (met: Int, total: Int)?,
                              blockers: [ProjectBlocker], now: Date, l10n: OrbitL10n) -> [Row] {
        let into = RunSettings.mainBranchName(view.upstreamRef)
        var rows = [
            Row(l10n.t(S.approvalMergeBranch), [Run(PromotionCards.shortRef(view.sourceRef), .mono)]
                + (view.commitsAhead.map {
                    [Run(" · " + l10n.t(P.mergeCommitsAhead, ["count": .number($0), "branch": .text(into)]))]
                } ?? [])),
            Row(l10n.t(P.projectTasks), [Run(PromotionCards.tasksLine(view, l10n: l10n))], bullets: view.tasks.map(\.title)),
            Row(l10n.t(S.approvalMergeChecks), view.checks.isEmpty
                ? [Run(l10n.t(P.promoteNoCheck))]
                : [Run(l10n.t(P.promoteChecksPassed), .ok)] + view.checks.flatMap { checkLine($0, l10n: l10n) }),
        ]
        var upstream: [Run] = []
        if let synced = view.upstream?.syncedAt.flatMap({ RelativeTime.ago($0, now: now) }) {
            upstream = [Run(l10n.t(P.promoteSynced, ["ago": .text(l10n.agoWords(synced))]) + " · ")]
        } else if let checked = view.upstreamShaChecked {
            upstream = runs(l10n.segments(P.promoteCheckedAgainst, ["sha": .text(short(checked))]), tag0: .mono)
                + [Run(" · ")]
        }
        rows.append(Row(into, upstream + [view.conflicts.isEmpty
            ? Run(l10n.t(P.mergeNoConflicts), .ok)
            : Run(l10n.t(P.mergeReasonConflict, ["count": .number(view.conflicts.count)]), .bad)]))
        if let met = criteriaMet, let line = PromotionCards.criteriaLine(met: met.met, of: met.total, l10n: l10n) {
            rows.append(Row(l10n.t(S.approvalMergeCriteria), [Run(line)]))
        }
        // The blockers a person still has to decide, on the tasks this merge would bring in.
        let brought = Set(view.taskIds)
        let open = blockers.filter { blocker in
            blocker.owner == "USER" && blocker.subjectType == "TASK"
                && blocker.subjectId.map(brought.contains) == true
        }
        if !open.isEmpty {
            rows.append(Row(l10n.t(P.projectBlockers),
                            [Run(l10n.t(P.promoteBlockersOpen, ["count": .number(open.count)]), .warn),
                             Run(" — " + l10n.t(P.promoteBlockersDecidedToo))],
                            bullets: open.map {
                                [ProjectPage.blockerHeadline($0, l10n: l10n).title, $0.subjectTitle ?? ""]
                                    .filter { !$0.isEmpty }.joined(separator: " · ")
                            }))
        }
        var lands: [Run] = view.landsTreeSha.map {
            runs(l10n.segments(P.promoteTestedTree, ["sha": .text(short($0))]), tag0: .mono) + [Run(" · ")]
        } ?? []
        lands.append(Run(l10n.t(view.landsAs == "MERGE_COMMIT" ? P.promoteAsMergeCommit : P.promoteFastForward)))
        if let files = view.filesChanged {
            lands.append(Run(" · " + l10n.t(P.checkoutFiles, ["count": .number(files)])))
        }
        rows.append(Row(l10n.t(S.approvalMergeLands), lands))
        return rows
    }

    // MARK: B — it is landing

    private static func merging(_ view: ProjectPromotionView, now: Date, l10n: OrbitL10n) -> [Row] {
        let running = view.execution?.state == "RUNNING"
        var status = PromotionCards.mergingStatusLine(view, l10n: l10n)
        if running, view.execution?.phase == "CHECK" {
            let into = RunSettings.mainBranchName(view.upstreamRef)
            if view.state != .rechecking {
                status = l10n.t(P.mergeStatusRechecking)
            } else if let moved = view.recheck?.upstreamMovedBy {
                status = l10n.t(P.promoteStatusMovedBy, ["branch": .text(into), "count": .number(moved)])
            } else {
                status = l10n.t(P.mergeStatusMovedRechecking, ["branch": .text(into)])
            }
            if let began = (view.recheck?.startedAt ?? view.recheckedAt).flatMap(RelativeTime.parse) {
                let elapsed = l10n.spanWords(RelativeTime.span(now.timeIntervalSince(began)))
                if let typicalMs = view.recheck?.typicalMs {
                    let typical = l10n.spanWords(RelativeTime.span(Double(typicalMs) / 1_000))
                    status += l10n.t(P.promoteElapsedOf, ["span": .text(elapsed), "typical": .text(typical)])
                } else {
                    status += l10n.t(P.promoteElapsed, ["span": .text(elapsed)])
                }
            }
        }
        return [Row(l10n.t(S.approvalMergeStatus), [Run(status)], spins: running),
                Row(l10n.t(P.projectWhoYou), [Run(PromotionCards.Words(l10n).nothingToDo)])]
    }

    // MARK: D — it cannot merge yet

    private static func blocked(_ view: ProjectPromotionView, item: ProjectOpenItemRow?,
                                landings: [ProjectLandTask], now: Date, l10n: OrbitL10n) -> [Row] {
        let source = PromotionCards.shortRef(view.sourceRef)
        let into = RunSettings.mainBranchName(view.upstreamRef)
        let failed = view.checks.filter { !$0.passed }
        let why: [Run]
        if view.blockedReason == "ALREADY_LANDED" {
            why = [Run(l10n.t(P.promoteNothingToMerge, ["source": .text(source), "branch": .text(into)]), .bad)]
        } else if view.blockedReason == "ERROR" {
            why = [Run(l10n.t(P.promoteStoppedOnError), .bad)]
        } else if !view.conflicts.isEmpty {
            let sep = l10n.t(S.ownerRequestListSeparator)
            why = runs(l10n.segments(P.promoteConflicts,
                                     ["count": .number(view.conflicts.count), "branch": .text(into)]), tag0: .bad)
                + view.conflicts.enumerated().flatMap { index, path in
                    (index > 0 ? [Run(sep)] : []) + [Run(path, .mono)]
                }
        } else if !failed.isEmpty {
            why = [Run(l10n.t(P.promoteChecksFailed), .bad)] + failed.flatMap { checkLine($0, l10n: l10n) }
        } else {
            why = [Run(l10n.t(P.promoteTreeNotBuilt, ["branch": .text(into)]), .bad)]
        }
        var rows = [Row(l10n.t(S.subagentWhy), why)]
        if let inFront = PromotionCards.blockedByLine(view, landings: landings, l10n: l10n) {
            rows.append(Row(PromotionCards.Words(l10n).blockedByLabel, [Run(inFront)]))
        }
        var then = l10n.t(P.promoteThen, ["source": .text(source), "branch": .text(into)])
        let left = item?.escalateAt.flatMap(RelativeTime.parse).map { $0.timeIntervalSince(now) }
        if let left, left > 0 {
            then += " · " + l10n.t(P.promoteGoesToYouAfter, ["span": .text(l10n.spanWords(RelativeTime.span(left)))])
        } else if item?.assignee == .coordinator {
            then += " · " + l10n.t(P.promoteGoesToYouLate)
        }
        rows.append(Row(l10n.t(P.promoteThenLabel), [Run(then)]))
        return rows
    }

    // MARK: C — it merged

    private static func merged(_ view: ProjectPromotionView, now: Date, l10n: OrbitL10n) -> [Row] {
        guard let merged = view.merged else { return [] }
        let source = PromotionCards.shortRef(view.sourceRef)
        let w = PromotionCards.Words(l10n)
        let who = merged.automatic == true ? w.byOrbit : w.byYou
        let when = RelativeTime.ago(merged.at, now: now).map { " · \(l10n.agoWords($0))" } ?? ""
        let ofSource = l10n.t(P.promoteMergeOf, ["source": .text(source)])
        var rows = [Row(l10n.t(S.approvalMergeCommit), [Run(short(merged.sha), .mono), Run(" · \(ofSource) · \(who)\(when)")]),
                    Row(PromotionCards.nowOnLabel(view, l10n: l10n), [Run(PromotionCards.nowOnMainLine(view, l10n: l10n))],
                        bullets: view.tasks.map(\.title))]
        if let undo = PromotionCards.revertLine(view) { rows.append(Row(l10n.t(OrbitL10n.Common.undo), [Run(undo, .mono)])) }
        rows.append(Row(l10n.t(P.promoteNextLabel), [Run(l10n.t(P.promoteKeepsGoing, ["source": .text(source)]))]))
        return rows
    }

    private static func checkLine(_ check: IntegrationCheckResult, l10n: OrbitL10n) -> [Run] {
        let elapsed = l10n.spanWords(ExceptionCards.checkDuration(check.durationMs ?? 0))
        return [Run(" · "), Run(check.command, .mono), Run(" · \(elapsed)")]
    }

    private static func runs(_ segments: [OrbitL10n.Segment], tag0: Face) -> [Run] {
        segments.flatMap { segment -> [Run] in
            switch segment {
            case .text(let value): return value.isEmpty ? [] : [Run(value)]
            case .tag(0, let children): return [Run(children.map(\.plainText).joined(), tag0)]
            case .tag(_, let children): return runs(children, tag0: tag0)
            }
        }
    }

    private static func short(_ sha: String) -> String { String(sha.prefix(7)) }
}
