import Foundation

/// The approval cards' words in the UI language, said where a card is drawn. The card models (`OrbitAskPreview`,
/// `BatchReview`, `ToolCallPreview`) keep the English their parity tests read; this says the same facts from the same
/// catalog keys the web (`ApprovalPanel.tsx`) and Android (`core/cards`) read.
public struct ApprovalWords: Sendable {
    public let l10n: OrbitL10n
    public init(_ l10n: OrbitL10n) { self.l10n = l10n }

    private typealias S = OrbitL10n.Sessions

    private func t(_ key: String, _ params: [String: OrbitL10n.Argument] = [:]) -> String { l10n.t(key, params) }
    private func counted(_ key: String, _ count: Int) -> String { l10n.t(key, ["count": .number(count)]) }

    // MARK: times

    /// An `ago` line ("just now", "12m ago", "3h 20m ago") in the UI language, as the web's `localizedAgo` reads one.
    /// Anything else keeps its own words.
    public func ago(_ text: String) -> String {
        if text == "just now" { return t(S.ownerRequestJustNow) }
        guard text.range(of: #"^\d+[smhd]( \d+[mh])? ago$"#, options: .regularExpression) != nil else { return text }
        let parts = text.dropLast(4).split(separator: " ")
        let count = OrbitL10n.Argument.text(String(parts[0].dropLast()))
        let rest = parts.count > 1 ? OrbitL10n.Argument.text(String(parts[1].dropLast())) : nil
        let span: String
        switch (parts[0].last, rest) {
        case ("s", _): span = t(S.ownerRequestSpanSeconds, ["count": count])
        case ("m", _): span = t(S.ownerRequestSpanMinutes, ["count": count])
        case ("h", nil): span = t(S.ownerRequestSpanHours, ["count": count])
        case ("h", let minutes?): span = t(S.ownerRequestSpanHoursMinutes, ["hours": count, "minutes": minutes])
        case (_, let hours?): span = t(S.ownerRequestSpanDaysHours, ["days": count, "hours": hours])
        default: span = t(S.ownerRequestSpanDays, ["count": count])
        }
        return t(S.ownerRequestAgo, ["span": .text(span)])
    }

    // MARK: a restructure (`DagApprovalPreview`)

    private func listTitle(_ dag: DagApprovalPreview) -> String {
        // The parser's own stand-in for a list the card does not name.
        dag.listTitle == "this list" ? t(S.approvalThisList) : dag.listTitle
    }
    public func title(_ dag: DagApprovalPreview) -> String { t(S.approvalDagTitle, ["list": .text(listTitle(dag))]) }
    public func summary(_ dag: DagApprovalPreview) -> String {
        t(S.approvalDagSummary, ["changes": .number(dag.ops.count), "before": .number(dag.edgesBefore), "after": .number(dag.edgesAfter)])
    }
    public func edges(_ dag: DagApprovalPreview) -> String {
        t(S.approvalDagEdges, ["before": .number(dag.edgesBefore), "after": .number(dag.edgesAfter)])
    }
    public func sentence(_ op: DagOpSummary) -> String {
        t(op.op == "add" ? S.approvalDagWaitsOn : S.approvalDagNoLongerWaitsOn,
          ["task": .text(op.taskTitle), "dependency": .text(op.dependsOnTitle)])
    }
    public func row(_ op: DagOpSummary) -> String {
        op.noop ? t(S.approvalDagAlreadySoLine, ["line": .text(sentence(op))]) : sentence(op)
    }
    public func impactLines(_ dag: DagApprovalPreview) -> [String] {
        if !dag.cycle.isEmpty { return [t(S.approvalDagCycle, ["path": .text(dag.cycle.joined(separator: " → "))])] }
        let lines = [(S.approvalDagRunnable, dag.becomingRunnable), (S.approvalDagManual, dag.becomingManual),
                     (S.approvalDagStops, dag.becomingBlocked)].filter { $0.1 > 0 }.map { counted($0.0, $0.1) }
        return lines.isEmpty ? [t(S.approvalDagNoChange)] : lines
    }

    // MARK: a batch (`BatchApprovalPreview`)

    public func title(_ batch: BatchApprovalPreview) -> String { counted(S.approvalBatchTitle, batch.taskCount) }
    public func createAction(_ count: Int) -> String { counted(S.approvalBatchCreate, count) }

    /// `Approvals.batchImpactRows`, each row said again from the count its kind carries.
    public func impactRows(_ batch: BatchApprovalPreview) -> [BatchImpactRow] {
        Approvals.batchImpactRows(batch).map { row in
            switch row.kind {
            case .starting: return BatchImpactRow(kind: row.kind, text: counted(S.approvalImpactStarting, batch.startingNow))
            case .waiting: return BatchImpactRow(kind: row.kind, text: counted(S.approvalImpactWaiting, batch.blocked))
            case .manualStart: return BatchImpactRow(kind: row.kind, text: counted(S.approvalImpactManual, batch.needsManualStart))
            case .cannotRun: return BatchImpactRow(kind: row.kind, text: counted(S.approvalImpactCannotRun, batch.notDispatchable))
            }
        }
    }

    /// `Approvals.batchDetailLine`.
    public func detailLine(_ batch: BatchApprovalPreview) -> String {
        var parts: [String] = []
        if !batch.lists.isEmpty { parts.append(t(S.approvalBatchInto, ["lists": .text(batch.lists.joined(separator: ", "))])) }
        if batch.edges > 0 { parts.append(counted(S.approvalBatchEdges, batch.edges)) }
        if let shape = shape(batch.tasks) { parts.append(shape) }
        return parts.joined(separator: " · ")
    }

    /// `Approvals.describeBatchShape`: what the arrows add up to.
    func shape(_ tasks: [BatchPreviewTask]) -> String? {
        guard !tasks.isEmpty else { return nil }
        if tasks.count == 1 { return t(S.approvalBatchShapeSingle) }
        let layers = Approvals.batchLayers(tasks)
        let depth = (layers.max() ?? 0) + 1
        if depth == 1 { return counted(S.approvalBatchShapeIndependent, tasks.count) }
        let widths = (0..<depth).map { d in layers.filter { $0 == d }.count }
        let width = widths.max() ?? 1
        if width == 1 { return counted(S.approvalBatchShapeChain, tasks.count) }
        if depth == 2, widths[0] == 1 { return t(S.approvalBatchShapeAfterOne, ["width": .number(width)]) }
        return t(S.approvalBatchShapeLevels, ["depth": .number(depth), "width": .number(width)])
    }

    public func levelName(_ level: BatchLevel) -> String { t(S.approvalBatchLevel, ["number": .number(level.number)]) }
    public func levelParallel(_ level: BatchLevel) -> String? {
        level.rows.count > 1 ? counted(S.approvalBatchParallel, level.rows.count) : nil
    }
    public func taskPageTitle(_ number: Int, of total: Int?) -> String {
        guard let total else { return t(S.approvalBatchTaskNumber, ["number": .number(number)]) }
        return t(S.approvalBatchTaskOf, ["number": .number(number), "total": .number(total)])
    }
    public func more(_ count: Int) -> String { counted(S.approvalMore, count) }

    /// `BatchTaskDetail.judgedBy`.
    public func judgedBy(_ detail: BatchTaskDetail) -> String? {
        let keys = ["EXECUTABLE": S.approvalBatchJudgedCommand, "VERIFICATION": S.approvalBatchJudgedCheck,
                    "EVIDENCE_JUDGMENT": S.approvalBatchJudgedEvidence, "OWNER_CONFIRMED": S.approvalBatchJudgedOwner]
        return keys[detail.completionCriterion].map { t($0) } ?? detail.judgedBy
    }

    // MARK: a single create (`CreateApprovalPreview`)

    /// A task that starts on a condition keeps that feature's own heading.
    public func heading(_ create: CreateApprovalPreview) -> String {
        if create.isProject { return t(S.approvalCreateProjectTitle, ["title": .text(create.title)]) }
        return create.startWhen != nil ? t(ConditionCopy.createTaskTitle) : t(S.approvalCreateTaskTitle)
    }
    public func badge(_ create: CreateApprovalPreview) -> String? {
        if create.isProject { return t(S.approvalCreateProjectBadge) }
        return create.startWhen != nil ? nil : t(S.approvalCreateTaskBadge)
    }
    public func detail(_ create: CreateApprovalPreview) -> String {
        var parts: [String] = []
        if let list = create.preview?.lists.first, !list.isEmpty { parts.append(t(S.approvalBatchInto, ["lists": .text(list)])) }
        if !create.criterion.isEmpty { parts.append(create.criterion) }
        return parts.joined(separator: " · ")
    }
    public func foldLabel(_ create: CreateApprovalPreview, open: Bool, chars: Int) -> String {
        if open { return t(create.isProject ? S.approvalCreateHideGoal : S.approvalCreateHideDescription) }
        return t(create.isProject ? S.approvalCreateFoldGoal : S.approvalCreateFoldDescription, ["chars": .number(chars)])
    }

    // MARK: a blocker, a merge check, a skipped check

    public func title(_ blocker: BlockerResolvePreview) -> String {
        blocker.projectTitle.isEmpty ? t(S.approvalBlockerUnblockThis)
            : t(S.approvalBlockerUnblock, ["project": .text(blocker.projectTitle)])
    }
    public func about(_ blocker: BlockerResolvePreview) -> String {
        blocker.subjectTitle.isEmpty ? blocker.kind : t(S.approvalBlockerAbout, ["subject": .text(blocker.subjectTitle)])
    }

    public func projectLine(_ check: MergeCheckChangePreview) -> String {
        check.projectTitle.isEmpty ? t(S.approvalMergeCheckThisProject) : check.projectTitle
    }
    public func commandLine(_ check: MergeCheckChangePreview, _ layer: String, after: Bool) -> String {
        check.value(layer + "CheckCommand", after: after)?.stringValue ?? t(S.approvalMergeCheckNone)
    }
    public func budgetLine(_ check: MergeCheckChangePreview, _ layer: String, after: Bool) -> String? {
        check.value(layer + "CheckTimeoutSeconds", after: after)?.intValue.map { counted(S.approvalMergeCheckSeconds, $0) }
    }

    public func taskLine(_ skip: SkipMergeCheckPreview) -> String {
        skip.taskTitle.isEmpty ? t(S.approvalSkipTaskFallback) : skip.taskTitle
    }
    public func projectLine(_ skip: SkipMergeCheckPreview) -> String? {
        skip.projectTitle.isEmpty ? nil : t(S.approvalSkipIn, ["project": .text(skip.projectTitle)])
    }
    public func note(_ skip: SkipMergeCheckPreview) -> String { t(S.approvalSkipNote, ["branch": .text(skip.mainBranch)]) }

    // MARK: Antigravity hooks trust (`AgyHooksTrustPreview`; web `HooksTrustCard`, Android `HooksTrustBody`/`HooksTrustActions`)

    public var agyHooksTrustTitle: String { t(S.agyHooksTrustTitle) }
    public var agyHooksTrustPinned: String { t(S.agyHooksTrustPinned) }
    public var agyHooksTrustTrust: String { t(S.agyHooksTrustAction) }
    public var agyHooksTrustOpenFile: String { t(S.agyHooksTrustOpenFile) }
    public var agyHooksTrustHideFile: String { t(S.agyHooksTrustHideFile) }
    public var agyHooksTrustUseBypass: String { t(S.agyHooksTrustUseBypass) }
    public var agyHooksTrustUseBypassHint: String { t(S.agyHooksTrustUseBypassHint) }
    public var agyHooksTrustBypassUnavailable: String { t(S.agyHooksTrustBypassUnavailable) }
    public var agyHooksTrustFootnote: String { t(S.agyHooksTrustFootnote) }
    public var agyHooksTrustWaiting: String { t(S.agyHooksTrustWaiting) }
    public func agyHooksTrustLead(_ path: String) -> String { t(S.agyHooksTrustLead, ["path": .text(path)]) }
    public func agyHooksTrustBefore(_ matcher: String) -> String {
        t(S.agyHooksTrustBefore, ["matcher": .text(agyHookMatcherWords(matcher))])
    }
    public func agyHooksTrustTimeout(_ seconds: Int) -> String { t(S.agyHooksTrustTimeout, ["seconds": .number(seconds)]) }

    /// "Before delegate and session_create calls · timeout 10s", or without timeout when omitted.
    public func agyHooksTrustCaption(_ hook: AgyHooksTrustPreview.Hook) -> String {
        let head = agyHooksTrustBefore(hook.matcher)
        guard let timeout = hook.timeoutSeconds else { return head }
        return "\(head) · \(agyHooksTrustTimeout(timeout))"
    }

    /// Plain description of a hook's tool-name matcher. Mirrors `agyHookMatcherWords` in
    /// `src/shared/src/agyHookTrust.ts`.
    public func agyHookMatcherWords(_ matcher: String) -> String {
        let trimmed = matcher.trimmingCharacters(in: .whitespacesAndNewlines)
        if trimmed.isEmpty || trimmed == "*" || trimmed == ".*" { return t(S.agyHooksMatcherEvery) }
        let names = trimmed.split(separator: "|", omittingEmptySubsequences: false)
            .map { $0.trimmingCharacters(in: .whitespacesAndNewlines) }
        let isSimpleName: (String) -> Bool = { name in
            !name.isEmpty && name.allSatisfy {
                ($0.isASCII && ($0.isLetter || $0.isNumber)) || $0 == "_" || $0 == "." || $0 == ":" || $0 == "-"
            }
        }
        if names.allSatisfy(isSimpleName) {
            let list = names.count == 1
                ? names[0]
                : t(S.agyHooksMatcherList, [
                    "head": .text(names.dropLast().joined(separator: ", ")),
                    "tail": .text(names[names.count - 1]),
                ])
            return t(S.agyHooksMatcherCalls, ["list": .text(list)])
        }
        return t(S.agyHooksMatcherMatching, ["matcher": .text(trimmed)])
    }

    // MARK: a delete (`DeleteApprovalPreview`)

    public func heading(_ deleting: DeleteApprovalPreview) -> String {
        t(deleting.isRunner ? S.approvalDeleteRunnerTitle : S.approvalDeleteWorkspaceTitle)
    }
    public func badge(_ deleting: DeleteApprovalPreview) -> String {
        t(deleting.isRunner ? S.approvalRunnerBadge : S.approvalWorkspaceBadge)
    }
    /// The server's own count of what goes with a runner is said as it was filed.
    public func note(_ deleting: DeleteApprovalPreview) -> String {
        deleting.isRunner ? (deleting.workspaceImpact ?? t(S.approvalDeleteRunnerNote)) : t(S.approvalDeleteWorkspaceNote)
    }
    /// Where a deleted runner or workspace stands, read off the card's own input (`Approvals.deletePreview`'s status).
    public func deleteStatus(_ input: JSONValue?, isRunner: Bool, nowMs: Int64) -> String {
        guard isRunner else { return onRunner(input?["runner"]) }
        if input?["online"]?.boolValue == true { return t(OrbitL10n.Settings.runnerOnline) }
        guard let seen = input?["lastHeartbeatAt"]?.stringValue, !seen.isEmpty else { return t(OrbitL10n.Settings.runnerOffline) }
        return t(OrbitL10n.Settings.runnerOfflineLastSeen, ["when": .text(ago(RunnerAttention.ago(seen, nowMs: nowMs)))])
    }
    private func onRunner(_ runner: JSONValue?) -> String {
        guard let name = [runner?["displayName"], runner?["name"]].compactMap({ $0?.stringValue }).first(where: { !$0.isEmpty })
        else { return t(S.approvalOnNoRunner) }
        return t(S.approvalOnRunner, ["runner": .text(name)])
    }

    // MARK: a workspace write (`WorkspaceWritePreview`)

    public func heading(_ writing: WorkspaceWritePreview) -> String {
        t(writing.isCreate ? S.approvalWorkspaceCreateTitle : S.approvalWorkspaceChangeTitle)
    }
    public func action(_ writing: WorkspaceWritePreview) -> String {
        t(writing.isCreate ? S.approvalCreateIt : S.approvalSaveChanges)
    }
    public func workspaceStatus(_ input: JSONValue?) -> String { onRunner(input?["runner"]) }

    /// The words beside each value the write sets. Only the app's own words are said again — a caption, a field being
    /// cleared, the worktree switch; what the write sets is shown as it is.
    public func fields(_ writing: WorkspaceWritePreview, input: JSONValue?) -> [WorkspaceWritePreview.Field] {
        let captions = ["Working directory": ("workDir", S.approvalWorkspaceDirectory),
                        "Base instructions": ("systemPrompt", S.approvalWorkspaceBaseInstructions),
                        "Runtime instructions": ("appendSystemPrompt", S.approvalWorkspaceRuntimeInstructions),
                        "Runner": ("runner", S.approvalWorkspaceRunner), "Worktree": ("enableWorktree", S.approvalWorkspaceWorktree),
                        "Name": ("name", S.approvalWorkspaceName), "Description": ("description", S.approvalWorkspaceDescription),
                        "Merge target": ("defaultMergeTarget", S.approvalWorkspaceMergeTarget)]
        return writing.fields.map { field in
            guard let (key, caption) = captions[field.caption] else { return field }
            let written = input?["changes"]?[key]
            var value = field.value
            if let on = written?.boolValue { value = t(on ? S.approvalWorkspaceWorktreeOn : S.approvalWorkspaceWorktreeOff) }
            if written?.stringValue == "" { value = t(S.approvalWorkspaceCleared) }
            return .init(caption: t(caption), value: value)
        }
    }

    // MARK: a provider write (`ProviderWritePreview`)

    public func heading(_ provider: ProviderWritePreview) -> String {
        switch provider.verb {
        case .add: return t(S.approvalProviderAddTitle)
        case .change: return t(S.approvalProviderChangeTitle)
        case .delete: return t(S.approvalProviderDeleteTitle)
        }
    }
    public func action(_ provider: ProviderWritePreview) -> String {
        switch provider.verb {
        case .add: return t(S.approvalProviderAdd)
        case .change: return t(S.approvalSaveChanges)
        case .delete: return t(S.approvalDeleteIt)
        }
    }
    public func modelsCaption(_ provider: ProviderWritePreview) -> String {
        t(provider.verb == .change ? S.approvalProviderModelsReplace : S.approvalProviderModels)
    }
    public func note(_ provider: ProviderWritePreview) -> String? {
        switch provider.verb {
        case .add: return nil
        case .change: return t(S.approvalProviderChangeNote)
        case .delete: return t(S.approvalProviderDeleteNote)
        }
    }
    public func fields(_ provider: ProviderWritePreview) -> [ProviderWritePreview.Field] {
        let captions = ["Label": S.approvalProviderLabel, "Protocol": S.approvalProviderProtocol, "Base URL": S.approvalProviderBaseUrl,
                        "API key": S.approvalProviderApiKey, "Default model": S.approvalProviderDefaultModel]
        return provider.fields.map { field in
            guard let caption = captions[field.caption] else { return field }
            // The key itself is never on the card: this is the parser's own line for "there is one".
            return .init(caption: t(caption), value: field.caption == "API key" ? t(S.approvalProviderKeySet) : field.value,
                         mono: field.mono)
        }
    }
    public func detail(_ model: ProviderWritePreview.Model) -> String {
        let size = model.context.hasSuffix(" context") ? String(model.context.dropLast(" context".count)) : ""
        return [model.label, size.isEmpty ? model.context : t(S.approvalProviderContext, ["size": .text(size)])]
            .filter { !$0.isEmpty }.joined(separator: " · ")
    }

    // MARK: a plain tool call (`ToolCallPreview`)

    public func toolHeading(toolName: String?, input: JSONValue?) -> String {
        switch toolName {
        case "Bash": return t(S.approvalToolRunCommand)
        case "Edit", "MultiEdit": return t(S.approvalToolEditFile)
        case "Write": return t(S.approvalToolWriteFile)
        case "Read": return t(S.approvalToolReadFile)
        case "NotebookEdit": return t(S.approvalToolEditNotebook)
        case "WebFetch": return t(S.approvalToolFetchPage)
        case "WebSearch": return t(S.approvalToolSearchWeb)
        case "Grep", "Glob": return t(S.approvalToolSearchFiles)
        default: return t((input?["command"]?.stringValue ?? "").isEmpty ? S.approvalToolCall : S.approvalToolRunCommand)
        }
    }

    /// A chip in the UI language, read back from the words `ToolCallPreview.make` gave it. A chip that is the agent's own
    /// (a glob) keeps them.
    public func chip(_ label: String) -> String {
        switch label {
        case "runs in background": return t(S.approvalToolBackground)
        case "sandbox off": return t(S.approvalToolSandboxOff)
        case "Every occurrence": return t(S.approvalToolEveryOccurrence)
        default: break
        }
        func groups(_ pattern: String) -> [String]? {
            guard let regex = try? NSRegularExpression(pattern: "^" + pattern + "$"),
                  let match = regex.firstMatch(in: label, range: NSRange(label.startIndex..., in: label)) else { return nil }
            return (1..<match.numberOfRanges).compactMap { Range(match.range(at: $0), in: label).map { String(label[$0]) } }
        }
        if let m = groups(#"timeout ([\d.]+) (min|s)"#) {
            return t(S.approvalToolTimeout, ["duration": .text(t(m[1] == "min" ? S.approvalToolMinutes : S.approvalToolSeconds,
                                                                 ["count": .text(m[0])]))])
        }
        if let m = groups(#"(\d+) (edit|line)s?"#), let count = Int(m[0]) {
            return counted(m[1] == "edit" ? S.approvalToolEdits : S.approvalToolLines, count)
        }
        if let m = groups(#"lines (-?\d+)–(-?\d+)"#) { return t(S.approvalToolLineRange, ["from": .text(m[0]), "to": .text(m[1])]) }
        if let m = groups(#"from line (-?\d+)"#) { return t(S.approvalToolLineFrom, ["from": .text(m[0])]) }
        if let m = groups("in (.+)") { return t(S.approvalToolIn, ["path": .text(m[0])]) }
        return label
    }

    // MARK: a coordinator's question, and the record a decision leaves

    /// `CoordinatorQuestions.askedLine`.
    public func askedLine(since: String, now: Date = Date()) -> String {
        t(S.approvalCoordinatorAsked, ["ago": .text(ago(RelativeTime.ago(since, now: now) ?? "just now"))])
    }

    /// The `ReviewRecords` footers in the UI language, from the same facts.
    public func evidenceRecord(revision: String, at: Date) -> ReviewRecordFooter {
        ReviewRecordFooter(mark: .done, line: byYou(S.approvalRecordDone, at),
                           detail: t(S.approvalRecordOnRev, ["revision": .text(revision)]))
    }
    public func ownerConfirmedRecord(at: Date, reportedAt: String?) -> ReviewRecordFooter {
        let report = reportedAt.flatMap { OwnerConfirmations.receiptTime($0) }
        return ReviewRecordFooter(mark: .done, line: byYou(S.approvalRecordDone, at),
                                  detail: report.map { t(S.approvalRecordOnReport, ["time": .text($0)]) })
    }
    public func startedRecord(criteria: Int, seal: String, at: Date) -> ReviewRecordFooter {
        ReviewRecordFooter(mark: .done, line: byYou(S.approvalRecordStarted, at),
                           detail: sealed(S.approvalRecordOnCriteria, criteria, seal))
    }
    public func confirmedRecord(criteria: Int, seal: String, changes: String?, at: Date) -> ReviewRecordFooter {
        var detail = sealed(S.approvalRecordCriteria, criteria, seal)
        if let changes, !changes.isEmpty { detail += " — \(changes)" }
        return ReviewRecordFooter(mark: .done, line: byYou(S.approvalRecordConfirmed, at), detail: detail)
    }
    public func criteriaRecord(approved: Bool, baseSeal: String, resultingSeal: String?, at: Date) -> ReviewRecordFooter {
        let base = CriteriaDecisions.shortSeal(baseSeal)
        guard approved else {
            return ReviewRecordFooter(mark: .refused, line: byYou(S.approvalRecordRefused, at),
                                      detail: t(S.approvalRecordSealStays, ["seal": .text(base)]))
        }
        return ReviewRecordFooter(mark: .done, line: byYou(S.approvalRecordApproved, at), detail: resultingSeal.map {
            t(S.approvalRecordResealed, ["from": .text(base), "to": .text(CriteriaDecisions.shortSeal($0))])
        })
    }
    private func sealed(_ key: String, _ count: Int, _ seal: String) -> String {
        t(key, ["count": .number(count), "seal": .text(CriteriaDecisions.shortSeal(seal))])
    }
    /// A time this client cannot say is left out rather than drawn as a dangling separator.
    private func byYou(_ key: String, _ at: Date) -> String {
        let time = ReviewRecords.time(at)
        let line = t(key, ["time": .text(time ?? "")])
        return time == nil ? line.replacingOccurrences(of: " · $", with: "", options: .regularExpression) : line
    }
}
