import Foundation

/// The words of the project page's remaining web sections, so the phone draws the page the web's
/// narrow layout draws, card for card: the Work overview's two banners (`ProjectPanoramaHeader.tsx`),
/// the coordinator's reachable-conversation body (`ProjectCoordinatorCard.tsx`), Blockers
/// (`ProjectBlockers.tsx`), the Run queue (`ProjectReadyToRun.tsx`), the criteria card's framing
/// (`ProjectAcceptanceCard.tsx`) and Instructions (`ProjectsPage.tsx`).
///
/// Pure and view-free; `ProjectPageCopyParityTests` holds the words to those sources.
extension ProjectPage {

    // MARK: - Work overview: when the work is not moving

    /// Readiness is not a dispatch failure. Only the queue's explicit manual-start facts name work.
    public static func manualReady(_ queue: ProjectReadyToRun?, status: ProjectStatus,
                                   started: Bool? = nil, paused: Bool = false) -> ProjectReadyToRun.ManualReady? {
        guard status == .open, started != false, !paused, let manual = queue?.manualReady,
              manual.count > 0 else { return nil }
        return manual
    }

    public static var manualReadyTitle: String { Words.english.manualReadyTitle }
    public static var manualReadyPress: String { Words.english.manualReadyPress }

    public static func manualReadySentence(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(P.projectManualReady, ["count": .number(count)])
    }

    /// Every task settled and the goal still open: the in-between state, said out loud.
    public static func wrappingUp(status: ProjectStatus, _ b: ProjectPanoramaBuckets,
                                 inFlight: ProjectIntegrationInFlight? = nil) -> Bool {
        let idle = b.running == 0 && b.ready == 0 && b.blocked == 0
        return status == .open && idle && b.awaitingVerification == 0 && b.failed == 0
            && b.done + b.cancelled > 0
            && (b.integrating ?? 0) == 0 && (b.onIntegrationLine ?? 0) == 0 && inFlight == nil
    }

    public static var wrapUpTitle: String { Words.english.wrapUpTitle }

    /// "All 13 tasks are settled. The project stays open until its outcome is confirmed."
    public static func wrapUpSentence(settled: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(P.projectWrapUp, ["count": .number(settled)])
    }

    // MARK: - Coordinator: a conversation that can be reached

    /// The row's one press, which always opens the conversation: while something there waits on the
    /// reader (`waiting`, the session's `pendingApprovals`), it says how much; otherwise it is the
    /// way in.
    public static func coordinatorPress(finished: Bool, waiting: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        finished || waiting == 0 ? l10n.t(P.projectOpenCoordinator)
            : l10n.t(P.projectReviewRequests, ["count": .number(waiting)])
    }

    public static var startNewCoordinator: String { Words.english.startNewCoordinator }

    public static func startNewCoordinatorDetail(finished: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(finished ? P.projectSplitReplaceFinished : P.projectSplitReplaceOpen)
    }

    /// Asked before replacing a conversation that is still open: the press ends it.
    public static var replaceCoordinatorQuestion: String { Words.english.replaceCoordinatorQuestion }
    public static var replaceCoordinatorDetail: String { Words.english.replaceCoordinatorDetail }
    public static var replaceCoordinatorConfirm: String { Words.english.replaceCoordinatorConfirm }
    public static var replaceCoordinatorKeep: String { Words.english.replaceCoordinatorKeep }

    // MARK: - Blockers

    /// A blocker's tag (who has to act, or what kind of delivery it is) and its headline.
    public struct BlockerHeadline: Equatable, Sendable {
        public let tag: String
        public let tone: TagTone
        public let title: String
    }

    /// The deliveries a machine may not settle, in the web's words: catalog keys for the tag and
    /// the title.
    private static let blockerReasonHeadlines: [String: (tag: String, tone: TagTone, title: String)] = [
        "OUTSIDE_DECLARED_SCOPE": (P.projectBlockerNeedsApproval, .warning, P.projectBlockerOutsideScope),
        "ACCEPTANCE_STANDARD_MOVED": (P.projectBlockerStandardMoved, .warning, P.projectBlockerCriterionChanged),
        "CRITERION_EXEMPTION_ARGUED": (P.projectBlockerNeedsDecision, .warning, P.projectBlockerExemption),
        "MERGE_REFUSED_BY_GIT": (P.projectBlockerMergeConflict, .danger, P.projectBlockerGitRefused),
    ]

    /// The closed set of blocker kinds the web names in words (`KIND_TITLE`); any other kind is
    /// spelled out from its code.
    private static let blockerKindTitles: [String: String] = [
        "WHO_UNRESOLVED": P.projectBlockerKindWhoUnresolved,
        "WHO_NOT_IN_TEAM": P.projectBlockerKindWhoNotInTeam,
        "WHO_DISABLED": P.projectBlockerKindWhoDisabled,
        "PROVIDER_UNAVAILABLE": P.projectBlockerKindProviderUnavailable,
        "RUNTIME_REQUIREMENT_UNMET": P.projectBlockerKindRuntimeUnmet,
        "NO_PROJECT_WORKSPACE": P.projectBlockerKindNoWorkspace,
        "NO_MATCHING_RUNNER": P.projectBlockerKindNoRunner,
        "MERGE_CONFLICT": P.projectBlockerMergeConflict,
        "TEST_FAILED": P.projectBlockerKindTestFailed,
        "VERIFICATION_FAILED": P.projectBlockerKindVerificationFailed,
        "BUDGET_EXHAUSTED": P.projectBlockerKindBudgetExhausted,
        "AWAITING_USER_APPROVAL": P.projectBlockerKindAwaitingApproval,
        "AWAITING_USER_INPUT": P.projectBlockerKindAwaitingInput,
        "POLICY_MANUAL_HOLD": P.projectBlockerKindManualHold,
        "DEPENDENCY_CYCLE": P.projectBlockerKindDependencyCycle,
        "COORDINATOR_UNAVAILABLE": P.projectBlockerKindCoordinatorUnavailable,
        "COORDINATOR_NO_PROGRESS": P.projectBlockerKindCoordinatorNoProgress,
        "HUMAN_DECISION_REQUIRED": P.projectBlockerKindHumanDecision,
        "UNKNOWN_FAILURE": P.projectBlockerKindUnknownFailure,
    ]

    /// Every other kind is named by its code, beside who has to act on it.
    public static func blockerHeadline(_ blocker: ProjectBlocker, l10n: OrbitL10n = OrbitL10n(.en)) -> BlockerHeadline {
        if let reason = blocker.detail.reason, let known = blockerReasonHeadlines[reason] {
            return BlockerHeadline(tag: l10n.t(known.tag), tone: known.tone, title: l10n.t(known.title))
        }
        let tag: (String, TagTone)
        switch blocker.owner {
        case "USER": tag = (l10n.t(OrbitL10n.Common.needsYou), .warning)
        case "COORDINATOR": tag = (l10n.t(P.projectCoordinator), .brand)
        default: tag = (l10n.t(P.projectBlockerOwnerSystem), .neutral)
        }
        if blocker.kind == SessionRunStart.unresolvedBlockerKind {
            // §10.3's one kind for eight codes. The kind is the routing word ("someone has to
            // change configuration or land something first — retrying will not help"); what it is
            // ABOUT is the code, which rides in the payload. The headline is the session card's,
            // keyed by the same `fixAction`, so the project page and the run's own page cannot
            // tell two stories about one refusal.
            let prose = SessionRunStart.refusalProse(blocker.detail.fixAction, l10n: l10n)
            return BlockerHeadline(tag: tag.0, tone: tag.1, title: prose.why)
        }
        if let kindTitle = blockerKindTitles[blocker.kind] {
            return BlockerHeadline(tag: tag.0, tone: tag.1, title: l10n.t(kindTitle))
        }
        let words = blocker.kind.lowercased().split(separator: "_").joined(separator: " ")
        let title = words.isEmpty ? blocker.kind : words.prefix(1).uppercased() + words.dropFirst()
        return BlockerHeadline(tag: tag.0, tone: tag.1, title: title)
    }

    /// What a `SOURCE_UNRESOLVED` blocker is about, under the headline: the refusal's own code and
    /// the ref that could not be resolved, then one line per task whose runs are refused while it
    /// stands. Empty for every other kind, whose row draws its own subject and paths instead.
    ///
    /// `titleFor` names a task; a task the page does not hold is named by its id, which is what
    /// the blocker itself carries.
    public static func blockerSourceLines(_ blocker: ProjectBlocker,
                                          titleFor: (String) -> String? = { _ in nil }) -> [String] {
        guard blocker.kind == SessionRunStart.unresolvedBlockerKind else { return [] }
        var lines: [String] = []
        let facts = [blocker.detail.code, blocker.detail.ref].compactMap { $0 }.filter { !$0.isEmpty }
        if !facts.isEmpty { lines.append(facts.joined(separator: " · ")) }
        for id in blocker.detail.taskIds {
            if let title = titleFor(id), !title.isEmpty { lines.append(title) } else { lines.append(id) }
        }
        return lines
    }

    /// The work a blocker is about, and for a moved standard, where that standard stands now.
    public static func blockerSubjectLine(_ blocker: ProjectBlocker, l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        var parts: [String] = []
        if let title = blocker.subjectTitle, !title.isEmpty { parts.append(title) }
        if blocker.detail.reason == "ACCEPTANCE_STANDARD_MOVED", let ordinal = blocker.criterionOrdinal,
           let revision = blocker.criterionRevision {
            parts.append(l10n.t(P.projectBlockerCriterionRevision,
                                ["ordinal": .number(ordinal), "revision": .number(revision)]))
        }
        return parts.isEmpty ? nil : parts.joined(separator: " · ")
    }

    /// The question a delivery a machine may not settle puts to the reader before any note is
    /// written, and the review dialog's two answers to it.
    public struct BlockerDecision: Equatable, Sendable {
        public let question: String
        public let acceptLabel: String
        public let keepLabel: String
    }

    /// In the web's words, keyed by the same reasons as the headlines: catalog keys.
    private static let blockerDecisions: [String: BlockerDecision] = [
        "CRITERION_EXEMPTION_ARGUED": BlockerDecision(
            question: P.projectBlockerAskExemption,
            acceptLabel: P.projectBlockerAcceptExplanation, keepLabel: P.projectBlockerLeaveOpen),
        "OUTSIDE_DECLARED_SCOPE": BlockerDecision(
            question: P.projectBlockerAskFiles,
            acceptLabel: P.projectBlockerAcceptFiles, keepLabel: P.projectBlockerLeaveOpen),
        "ACCEPTANCE_STANDARD_MOVED": BlockerDecision(
            question: P.projectBlockerAskCriterion,
            acceptLabel: P.projectBlockerConfirmCriterion, keepLabel: P.projectBlockerLeaveOpen),
        "MERGE_REFUSED_BY_GIT": BlockerDecision(
            question: P.projectBlockerAskConflict,
            acceptLabel: P.projectBlockerConflictResolved, keepLabel: P.projectBlockerLeaveOpen),
    ]

    /// The decision a blocker asks for; nil for every other kind, which is simply resolved.
    public static func blockerDecision(_ blocker: ProjectBlocker, l10n: OrbitL10n = OrbitL10n(.en)) -> BlockerDecision? {
        blocker.detail.reason.flatMap { blockerDecisions[$0] }.map {
            BlockerDecision(question: l10n.t($0.question), acceptLabel: l10n.t($0.acceptLabel),
                            keepLabel: l10n.t($0.keepLabel))
        }
    }

    /// The files, short enough for one line: the first whole, the next by name when it sits in the
    /// same directory, the rest counted.
    public static func blockerPathsLine(_ paths: [String]) -> String? {
        guard let first = paths.first else { return nil }
        let folder = first.range(of: "/", options: .backwards).map { String(first[..<$0.upperBound]) } ?? ""
        let shown = paths.prefix(2).enumerated().map { index, path -> String in
            let rest = String(path.dropFirst(folder.count))
            return index > 0 && !folder.isEmpty && path.hasPrefix(folder) && !rest.contains("/") ? rest : path
        }
        let hidden = paths.count - shown.count
        return (shown + (hidden > 0 ? ["+\(hidden)"] : [])).joined(separator: " · ")
    }

    /// "since 34d": how long it has stood.
    public static func blockerSince(_ firstSeenAt: String?, now: Date, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let at = firstSeenAt.flatMap(RelativeTime.parse) else { return l10n.t(P.projectSinceNow) }
        let elapsed = now.timeIntervalSince(at)
        if elapsed < 60 { return l10n.t(P.projectSinceNow) }
        if elapsed < 3_600 { return l10n.t(P.projectSinceMinutes, ["count": .number(Int(elapsed / 60))]) }
        if elapsed < 86_400 { return l10n.t(P.projectSinceHours, ["count": .number(Int(elapsed / 3_600))]) }
        return l10n.t(P.projectSinceDays, ["count": .number(Int(elapsed / 86_400))])
    }

    /// How one blocker ended, and when: "Auto-resolved — its condition no longer holds (08-21 16:12)".
    public static func blockerResolution(_ blocker: ProjectBlocker, timeZone: TimeZone = .current,
                                         l10n: OrbitL10n = OrbitL10n(.en), reader: TeamAccounts.Reader? = nil) -> String {
        let when = blocker.resolvedAt.flatMap(RelativeTime.parse).map { " (\(shortTime($0, timeZone)))" } ?? ""
        let note = blocker.resolutionNote?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        switch blocker.resolvedBy {
        case "AUTO":
            return l10n.t(P.projectBlockerAutoResolved,
                          ["note": .text(note.isEmpty ? l10n.t(P.projectBlockerConditionGone) : note), "when": .text(when)])
        case "USER":
            return l10n.decided(P.projectBlockerResolvedByYou, P.projectBlockerResolvedByMember,
                                by: reader?.decidedBy(blocker.resolvedByUserId, l10n: l10n),
                                ["note": .text(note.isEmpty ? l10n.t(P.projectBlockerNoReason) : note), "when": .text(when)])
        case "COORDINATOR":
            return note.isEmpty ? l10n.t(P.projectBlockerResolvedByCoordinator, ["when": .text(when)])
                : l10n.t(P.projectBlockerResolvedByCoordinatorNote, ["note": .text(note), "when": .text(when)])
        default: return l10n.t(P.projectBlockerResolved, ["when": .text(when)])
        }
    }

    private static func shortTime(_ date: Date, _ timeZone: TimeZone) -> String {
        var calendar = Calendar(identifier: .gregorian)
        calendar.timeZone = timeZone
        let c = calendar.dateComponents([.month, .day, .hour, .minute], from: date)
        return String(format: "%02d-%02d %02d:%02d", c.month ?? 0, c.day ?? 0, c.hour ?? 0, c.minute ?? 0)
    }

    public static func blockersOpen(_ count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(P.projectBlockersOpen, ["count": .number(count)])
    }

    /// "Who not in team · 合并 TasksView 的两个独立轮询循环": a blocker named for its dialog and its
    /// resolved row.
    public static func blockerName(_ blocker: ProjectBlocker, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        [blockerHeadline(blocker, l10n: l10n).title, blocker.subjectTitle ?? ""].filter { !$0.isEmpty }
            .joined(separator: " · ")
    }

    /// One resolved row: the blocker, then how it ended.
    public static func blockerResolvedLine(_ blocker: ProjectBlocker, timeZone: TimeZone = .current,
                                           l10n: OrbitL10n = OrbitL10n(.en), reader: TeamAccounts.Reader? = nil) -> String {
        "\(blockerName(blocker, l10n: l10n)) — \(blockerResolution(blocker, timeZone: timeZone, l10n: l10n, reader: reader))"
    }

    /// "4 resolved · latest: Auto-resolved — its condition no longer holds (08-21 16:12)"; nil when
    /// none were.
    public static func blockersResolvedSummary(_ blockers: ProjectBlockers,
                                               timeZone: TimeZone = .current,
                                               l10n: OrbitL10n = OrbitL10n(.en),
                                               reader: TeamAccounts.Reader? = nil) -> String? {
        guard blockers.resolvedCount > 0, let latest = blockers.resolved.first else { return nil }
        return l10n.t(P.projectBlockersResolved,
                      ["count": .number(blockers.resolvedCount),
                       "line": .text(blockerResolution(latest, timeZone: timeZone, l10n: l10n, reader: reader))])
    }

    /// What the resolve dialog says under its title, in the web dialog's order: which blocker, the
    /// decision it asks for, what that decision rests on — each under its label — and that the note
    /// is kept.
    public static func resolveBlockerMessage(_ blocker: ProjectBlocker, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let w = Words(l10n)
        let reason = blocker.detail.reason
        let argument = blocker.agentArgument?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        let criterion = blocker.criterionText?.trimmingCharacters(in: .whitespacesAndNewlines) ?? ""
        var parts = [blockerName(blocker, l10n: l10n)]
        if let decision = blockerDecision(blocker, l10n: l10n) {
            parts.append("\(w.blockerDecisionLabel)\n\(decision.question)")
        }
        if reason == "CRITERION_EXEMPTION_ARGUED", !argument.isEmpty {
            parts.append("\(w.blockerArgumentLabel)\n\(argument)")
        }
        if reason == "CRITERION_EXEMPTION_ARGUED" || reason == "ACCEPTANCE_STANDARD_MOVED", !criterion.isEmpty {
            parts.append("\(w.blockerCriterionLabel)\n\(criterion)")
        }
        if !blocker.detail.paths.isEmpty {
            parts.append(([w.blockerFilesLabel] + blocker.detail.paths).joined(separator: "\n"))
        }
        parts.append("\(w.resolveBlockerNote).")
        return parts.joined(separator: "\n\n")
    }

    /// A decision is reviewed and answered in its own words; any other blocker is resolved.
    public static func resolveBlockerPress(_ blocker: ProjectBlocker, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(blockerDecision(blocker) == nil ? P.projectBlockerResolveEllipsis : P.projectBlockerReview)
    }

    public static func resolveBlockerTitle(_ blocker: ProjectBlocker, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(blockerDecision(blocker) == nil ? P.projectBlockerResolveTitle : P.projectBlockerReviewTitle)
    }

    /// What the note field asks for.
    public static func resolveBlockerQuestion(_ blocker: ProjectBlocker, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(blockerDecision(blocker) == nil ? P.projectBlockerWhyGone : P.projectBlockerWhatVerified)
    }

    public static func resolveBlockerConfirm(_ blocker: ProjectBlocker, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        blockerDecision(blocker, l10n: l10n)?.acceptLabel ?? l10n.t(P.projectBlockerResolve)
    }

    public static func resolveBlockerKeep(_ blocker: ProjectBlocker, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        blockerDecision(blocker, l10n: l10n)?.keepLabel ?? l10n.t(OrbitL10n.Common.cancel)
    }

    public static var resolveBlockerNote: String { Words.english.resolveBlockerNote }
    /// The labels the dialog puts over the decision and what it rests on.
    public static var blockerDecisionLabel: String { Words.english.blockerDecisionLabel }
    public static var blockerArgumentLabel: String { Words.english.blockerArgumentLabel }
    public static var blockerCriterionLabel: String { Words.english.blockerCriterionLabel }
    public static var blockerFilesLabel: String { Words.english.blockerFilesLabel }
    /// The server's limit on the reason.
    public static let blockerReasonLimit = 2000

    // MARK: - Run queue

    /// "7 ready · sorted by work unblocked".
    public static func queueSummary(_ q: ProjectReadyToRun, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var parts: [String] = []
        if q.runningCount > 0 { parts.append(l10n.t(P.projectQueueRunning, ["count": .number(q.runningCount)])) }
        if q.queuedCount > 0 { parts.append(l10n.t(P.projectQueueQueued, ["count": .number(q.queuedCount)])) }
        parts.append(l10n.t(P.projectQueueReady, ["count": .number(q.readyCount)]))
        if q.pausedCount > 0 { parts.append(l10n.t(P.projectQueueReadyPaused, ["count": .number(q.pausedCount)])) }
        let active = q.runningCount + q.queuedCount > 0
        let ranking: String
        if q.impactTruncated != nil {
            ranking = l10n.t(active ? P.projectQueueOrderActiveStable : P.projectQueueOrderStable)
        } else {
            ranking = l10n.t(active ? P.projectQueueOrderReadyByImpact : P.projectQueueOrderByImpact)
        }
        return (parts + [ranking]).joined(separator: " · ")
    }

    /// The line under the rows.
    public static func queueHelp(_ q: ProjectReadyToRun, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        var parts: [String] = []
        if q.runningCount + q.queuedCount > 0 { parts.append(l10n.t(P.projectQueueHelpActive)) }
        if q.readyCount > 0 { parts.append(l10n.t(P.projectQueueHelpReady)) }
        if q.pausedCount > 0 { parts.append(l10n.t(P.projectQueueHelpPaused)) }
        return parts.joined(separator: " ")
    }

    public static var queueEmpty: String { Words.english.queueEmpty }

    public static func queueImpactTruncated(maxTasks: Int,
                                            l10n: OrbitL10n = OrbitL10n(.en)) -> (title: String, detail: String) {
        (l10n.t(P.projectImpactNotComputed),
         l10n.t(P.projectImpactNotComputedBody, ["count": .number(maxTasks)]))
    }

    /// A row's state line: "Prerequisites complete", "Waiting for runner", "Work in progress",
    /// "List paused · Backlog".
    public static func queueRowState(_ item: ProjectReadyToRun.Item, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch item.runState {
        case .running:
            return runningLabel(runReason: item.runReason, runStalled: item.runStalled, l10n: l10n)
                ?? l10n.t(P.projectWorkInProgress)
        case .queued: return l10n.t(P.projectWaitingForRunner)
        case .paused:
            guard let title = item.pausedList?.title, !title.isEmpty else { return l10n.t(P.projectListPaused) }
            return "\(l10n.t(P.projectListPaused)) · \(title)"
        case .ready: return l10n.t(P.projectPrerequisitesComplete)
        }
    }

    /// What starting it releases: "Unblocks 3 tasks", or why that was not ranked.
    public static func queueImpact(_ item: ProjectReadyToRun.Item, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let n = item.downstreamBlocked else {
            switch item.runState {
            case .ready: return l10n.t(P.projectReadyNow)
            case .paused: return l10n.t(P.projectReadyAfterResume)
            default: return l10n.t(P.projectImpactNotRanked)
            }
        }
        return l10n.t(P.projectUnblocks, ["count": .number(n)])
    }

    public static var runPress: String { Words.english.runPress }
    public static var runPressStarting: String { Words.english.runPressStarting }
    public static var openRunSession: String { Words.english.openRunSession }
    public static var resumeListPress: String { Words.english.resumeListPress }
    /// Recorded with the resume, so the list's history says where it came from: sent to the server,
    /// so it stays English.
    public static let resumeListNote = "Resumed from the project Run queue"

    /// The row's state when it has no press of its own.
    public static func queueRowTag(_ state: ProjectReadyToRun.RunState, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        switch state {
        case .running: return l10n.t(OrbitL10n.Common.running)
        case .paused: return l10n.t(P.projectPaused)
        default: return l10n.t(P.projectQueued)
        }
    }

    public static func resumeListQuestion(_ list: ProjectReadyToRun.PausedList, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(P.projectResumeTitle, ["title": .text(list.title)])
    }

    /// What resuming the WHOLE list would set loose, before it is pressed.
    public static func resumeListDetail(_ item: ProjectReadyToRun.Item, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        guard let list = item.pausedList else { return l10n.t(P.projectResumeNeeded) }
        let auto = list.autoRunReadyCount
        let immediate = auto > 0 ? l10n.t(P.projectResumeImmediate, ["count": .number(auto)]) : ""
        return l10n.t(P.projectResumeBody, ["count": .number(list.readyCount), "immediate": .text(immediate)])
    }

    // MARK: - Acceptance criteria, as the card frames them

    /// How many rows the card lists before it says how many more there are: four on a phone, twelve
    /// where there is room.
    public static let criteriaPreviewCompact = 4
    public static let criteriaPreviewRegular = 12

    public static func criteriaStanding(count: Int, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(P.acceptStanding, ["count": .number(count)])
    }

    public static var noCriteria: String { Words.english.noCriteria }

    /// The press that shows the rest, and what it says about what is hidden; nil when nothing is.
    public static func criteriaDisclosure(total: Int, limit: Int, expanded: Bool,
                                          compact: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> (press: String, meta: String)? {
        guard total > limit else { return nil }
        let press = expanded
            ? l10n.t(P.acceptShowFirst, ["count": .number(limit)])
            : l10n.t(compact ? P.acceptViewAll : P.acceptShowAll, ["count": .number(total)])
        return (press, expanded ? l10n.t(P.acceptShowingAll, ["count": .number(total)])
                    : l10n.t(P.acceptMoreHidden, ["count": .number(total - limit)]))
    }

    public static var criteriaOutcomeNote: String { Words.english.criteriaOutcomeNote }
    public static var howItsChecked: String { Words.english.howItsChecked }

    // MARK: - Instructions

    public static var instructionsHeading: String { Words.english.instructionsHeading }
    public static var noInstructions: String { Words.english.noInstructions }

    // MARK: - Goal

    /// The goal leads the page under the title, folded to its first two lines with a disclosure for
    /// the rest (web's `ProjectGoalCard` with `folded`): every block below reports on it.
    public static var goalHeading: String { Words.english.goalHeading }
    public static var noGoal: String { Words.english.noGoal }
    public static let goalFoldedLines = 2

    public static func goalToggle(expanded: Bool, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(expanded ? OrbitL10n.Common.showLess : P.projectShowFullGoal)
    }

    // MARK: - Details

    /// What the page keeps below the decisions, as the web's `project-details-nav` jumps to it.
    public enum DetailsLink: String, CaseIterable, Sendable, Identifiable {
        case tasks
        case howItRuns
        case instructions

        public var id: String { rawValue }

        public var label: String { label(OrbitL10n(.en)) }

        public func label(_ l10n: OrbitL10n) -> String {
            switch self {
            case .tasks: l10n.t(P.projectTasks)
            case .howItRuns: l10n.t(P.projectHowItRuns)
            case .instructions: l10n.t(P.projectInstructions)
            }
        }
    }

    public static var detailsTitle: String { Words.english.detailsTitle }

    /// How it runs only on a project that has started, or whose read does not say — the block it
    /// jumps to is drawn on the same terms (`RunSettings.shown`).
    public static func detailsLinks(started: Bool?) -> [DetailsLink] {
        RunSettings.shown(started: started) ? [.tasks, .howItRuns, .instructions] : [.tasks, .instructions]
    }

    // MARK: - The header's ⋯ menu

    /// The project's own actions, listed in the header's ⋯ menu under the share items (web's
    /// `projectMenuItems`), each only while the server would accept it: Start project… before the
    /// project has started — the owner's start needs no plan, unlike the coordinator's request —
    /// Record as done… and Record as cancelled… while it is open, Reopen project… once it is not,
    /// and Delete project… only while nothing is filed under it, since the server refuses to delete
    /// a project that has tasks.
    public enum MenuAction: String, CaseIterable, Sendable, Identifiable {
        case start
        case done
        case cancelled
        case reopen
        case delete

        public var id: String { rawValue }

        public var label: String { label(OrbitL10n(.en)) }

        public func label(_ l10n: OrbitL10n) -> String {
            switch self {
            case .start: l10n.t(P.projectMenuStart)
            case .done: l10n.t(P.projectPressDoneEntry)
            case .cancelled: l10n.t(P.projectPressCancelEntry)
            case .reopen: l10n.t(P.projectPressReopenEntry)
            case .delete: l10n.t(P.projectMenuDelete)
            }
        }
    }

    /// The status actions, in the menu's order; Delete is apart (`menuOffersDelete`), after its own
    /// separator.
    public static func menuStatusActions(status: ProjectStatus, started: Bool?) -> [MenuAction] {
        guard status == .open else { return [.reopen] }
        return (started == false ? [.start] : []) + [.done, .cancelled]
    }

    public static func menuOffersDelete(taskCount: Int) -> Bool {
        taskCount == 0
    }

    /// Delete project…'s question names the project: it is the one press on the page nothing undoes,
    /// and the only place the reader can tell which project they are about to lose.
    public static func deleteTitle(_ title: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(P.projectDeleteTitle, ["title": .text(title)])
    }

    public static var deleteMessage: String { Words.english.deleteMessage }
    public static var deleteConfirm: String { Words.english.deleteConfirm }

    // MARK: - Tasks

    /// A row's tags inside its band. The lane tag goes when the band's heading already says it
    /// ("Ready · can start now" under "Ready · can start now", "Failed" under "Failed · …"); one that
    /// says more ("Ready · automatic dispatch") stays.
    public static func rowTags(_ task: ProjectTaskRow, heading: String, ref: String?,
                               upstreamRef: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> [Tag] {
        var tags: [Tag] = []
        if let lane = workTag(task, l10n: l10n), lane.text != heading, !heading.hasPrefix(lane.text + " · ") {
            tags.append(lane)
        }
        if let line = integrationTag(task, ref: ref, upstreamRef: upstreamRef, l10n: l10n) { tags.append(line) }
        return tags
    }

    // MARK: - The page's words, in one language

    /// The page's fixed words in the reader's language (the views read `@Environment(\.l10n)`);
    /// the static members above are these in English.
    public struct Words: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }
        static let english = Words(OrbitL10n(.en))

        public var readyUntilStarted: String { l10n.t(P.projectReadyUntilStarted) }
        public var noTasksYet: String { l10n.t(P.projectNoTasksYet) }
        public var workOverview: String { l10n.t(P.projectWorkOverview) }
        public var coordinatorRowLabel: String { l10n.t(P.projectCoordinator) }
        public var openItemsHeading: String { l10n.t(P.projectOpenItems) }
        public var needsYouGroup: String { l10n.t(P.projectNeedsYouGroup) }
        public var nothingNeedsYou: String { l10n.t(P.projectNothingNeedsYou) }
        public var openItemsUnreadable: String { l10n.t(P.projectNeedsYouUnread) }
        public var retry: String { l10n.t(OrbitL10n.Common.retry) }
        public var manualReadyTitle: String { l10n.t(P.projectManualReadyTitle) }
        public var manualReadyPress: String { l10n.t(P.projectOpenTask) }
        public var wrapUpTitle: String { l10n.t(P.projectWrapUpTitle) }
        public var startNewCoordinator: String { l10n.t(OrbitL10n.Sessions.composerNewCoordinator) }
        public var replaceCoordinatorQuestion: String { l10n.t(P.projectReplaceTitleOpen) }
        public var replaceCoordinatorDetail: String { l10n.t(P.projectReplaceBodyOpen) }
        public var replaceCoordinatorConfirm: String { l10n.t(P.projectReplaceConfirmOpen) }
        public var replaceCoordinatorKeep: String { l10n.t(P.projectReplaceCancel) }
        public var resolveBlockerNote: String { l10n.t(P.projectBlockerRecords) }
        public var blockerDecisionLabel: String { l10n.t(P.projectBlockerYourDecision) }
        public var blockerArgumentLabel: String { l10n.t(P.projectAgentExplanation) }
        public var blockerCriterionLabel: String { l10n.t(P.projectCurrentCriterion) }
        public var blockerFilesLabel: String { l10n.t(P.projectBlockerFiles) }
        public var blockersTitle: String { l10n.t(P.projectBlockers) }
        public var runQueueTitle: String { l10n.t(P.projectRunQueue) }
        public var queueEmpty: String { l10n.t(P.projectRunQueueEmpty) }
        public var runPress: String { l10n.t(P.projectRun) }
        public var runPressStarting: String { l10n.t(P.projectRunStarting) }
        public var openRunSession: String { l10n.t(P.projectOpenSession) }
        public var resumeListPress: String { l10n.t(P.projectResumeList) }
        public var noCriteria: String { l10n.t(P.acceptNone) }
        public var criteriaOutcomeNote: String { l10n.t(P.acceptNoteCompact) }
        public var howItsChecked: String { l10n.t(P.acceptHowChecked) }
        public var instructionsHeading: String { l10n.t(P.projectInstructions) }
        public var noInstructions: String { l10n.t(P.projectNoInstructions) }
        public var goalHeading: String { l10n.t(P.projectGoal) }
        public var noGoal: String { l10n.t(P.projectNoGoal) }
        public var detailsTitle: String { l10n.t(P.projectDetails) }
        public var deleteMessage: String { l10n.t(P.projectDeleteBody) }
        public var deleteConfirm: String { l10n.t(OrbitL10n.Common.delete) }
        public var cancel: String { l10n.t(OrbitL10n.Common.cancel) }
    }
}
