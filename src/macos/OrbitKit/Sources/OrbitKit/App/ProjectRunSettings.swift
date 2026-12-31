import Foundation

/* ─────────────────────────────────────────────────────────────────────────────────────────────
   THE PROJECT PAGE'S HALF OF STARTING A PROJECT, AND "HOW IT RUNS" AFTERWARDS — THIS CLIENT'S HALF
   OF WEB'S `ProjectRunSettings.tsx`, THE PROJECT-PAGE PART OF `lib/projectStart.ts`, AND
   `defaultStartSettings` IN `StartProjectCard.tsx` (mock board3 ②③)
   ─────────────────────────────────────────────────────────────────────────────────────────────

   BEFORE THE START
   ----------------
   A project nobody has started says so ("Not started"), and its Open items lead with the start: the
   coordinator's request when there is one — "Start this project?", what it suggests, and Review,
   which goes to the one place the request is answered, the card in the coordinator conversation —
   and otherwise the owner's own "Start…", which opens that same card over the page, set by the
   default rule (`StartProject.defaultSettings`).

   AFTER IT
   --------
   Every setting the start card set is changed in one block, How it runs: where tasks land (until
   the first landing locks it), what the coordinator does, how many run at once, the merge check,
   how long an exception waits on the coordinator, and Pause project. A question the start card
   answered is changed here afterwards, and nowhere else. Every project is Automatic, so the
   coordinator's row is a sentence with no switch (docs/mocks/all-projects-automatic ①), and the
   summary opens with where the work lands (②).

   EVERY WORD IS THE BROWSER'S
   ---------------------------
   `ProjectRunSettingsCopyParityTests` reads `lib/projectStart.ts` and `ProjectRunSettings.tsx` back
   against the words below; the derivations are held to the browser's own examples by
   `ProjectRunSettingsTests`.
   ───────────────────────────────────────────────────────────────────────────────────────────── */

// MARK: - the words: the start, as the project page says it

extension StartProject {

    /// The project page's words about the start, in one UI language, read from the shared catalog;
    /// the static members below are the English ones.
    public struct PageWords: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var notStarted: String { l10n.t(OrbitL10n.Projects.startNotStarted) }
        public var rowAsked: String { l10n.t(OrbitL10n.Projects.startRowAsked) }
        public var rowOwn: String { l10n.t(OrbitL10n.Projects.startRowOwn) }
        public var rowNotAsked: String { l10n.t(OrbitL10n.Projects.startRowNotAsked) }
    }

    /// The project page's status tag for a project nobody has started.
    public static var notStarted: String { PageWords(OrbitL10n(.en)).notStarted }
    /// Who asked, leading the request's row under "Start this project?".
    public static var rowAsked: String { PageWords(OrbitL10n(.en)).rowAsked }
    /// The owner's own way to start a project nobody asked about — the same card, over the page.
    public static var rowOwn: String { PageWords(OrbitL10n(.en)).rowOwn }
    /// …said beside it: nobody is waiting on it, so it is quiet and counted in nothing.
    public static var rowNotAsked: String { PageWords(OrbitL10n(.en)).rowNotAsked }

    /// The request's row under its title: who asked, and what it suggests — "The coordinator asked
    /// · a project branch · at most 3 at a time". Directly into `main`: the main branch
    /// the start card opens with (`mainBranch(suggested:standing:)`), or — for a page holding no
    /// integration read — the one the request suggests.
    public static func requestSummary(_ settings: ProjectStartSettings, main: String? = nil,
                                      l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let main = main ?? RunSettings.mainBranchName(settings.upstreamRef)
        return [
            PageWords(l10n).rowAsked,
            settings.line.map { RunSettings.lineInSentence($0, main: main, l10n: l10n) }
                ?? l10n.t(OrbitL10n.Projects.startNoLine),
            l10n.t(OrbitL10n.Projects.startRunAtMostAtATime, ["count": .number(settings.maxConcurrentTasks)]),
        ].joined(separator: " · ")
    }

    /// What the start's row in Open items is, for a project page: the coordinator's request, the
    /// owner's own Start…, or nothing.
    public enum PageRow: Equatable, Sendable {
        /// The coordinator asked: its open `START_REQUEST`, answered on the card in its conversation.
        case asked(ProjectOpenItemRow)
        /// Nobody asked: the owner's own Start…, which opens the same card over the page.
        case own

        /// The coordinator's request, when the row is one — what Open items counts as needing you.
        public var request: ProjectOpenItemRow? {
            if case .asked(let row) = self { return row }
            return nil
        }
    }

    /// Which row the page draws. Only an OPEN project nobody has started draws one — a read that
    /// does not say whether it started is not a project waiting to be started — and the owner's own
    /// Start… only once the open-items read has answered: a request still on its way is not a
    /// project nobody asked about.
    public static func pageRow(status: ProjectStatus, started: Bool?,
                               openItems: ProjectOpenItemsView?) -> PageRow? {
        guard status == .open, started == false, let openItems else { return nil }
        if let request = openItems.startRequest { return .asked(request) }
        return .own
    }

    /// The settings a start takes when nobody suggested any — the rule the older confirmation door
    /// starts a project by, read off what the project page holds: the line the project is already
    /// on or its owner chose, else a project branch when its tasks wait on one another and main
    /// when they do not; the concurrency it has; the merge check it has. Web's
    /// `defaultStartSettings`.
    public static func defaultSettings(view: ProjectIntegrationView?, maxConcurrentTasks: Int?,
                                       graph: ProjectDependencyGraph?) -> ProjectStartSettings {
        let decided = view?.line.flatMap { $0 == .unknown ? nil : $0 }
        let line = decided ?? (graph.map(planHasDependencies) == true ? .projectBranch : .main)
        let branch = decided == .projectBranch ? view?.ref.flatMap { $0.isEmpty ? nil : "refs/heads/\($0)" } : nil
        // The main branch the project already stands on, where it has one: what a start that names
        // none would keep. The card's own order puts the owner's choices before it (`mainBranch`).
        let upstream = view?.upstreamRef.flatMap { $0.isEmpty ? nil : RunSettings.mainBranchRef($0) }
        return ProjectStartSettings(line: line, projectBranchName: branch, upstreamRef: upstream,
                                    maxConcurrentTasks: maxConcurrentTasks ?? 1,
                                    mergeCheckCommand: view?.mergeCheckCommand,
                                    landingCheckCommand: view?.landingCheckCommand,
                                    landingCheckTimeoutSeconds: view?.landingCheckTimeoutSeconds,
                                    mergeCheckTimeoutSeconds: view?.mergeCheckTimeoutSeconds)
    }

    /// Whether any live task of the plan waits on another. A run the server folded is a chain.
    static func planHasDependencies(_ graph: ProjectDependencyGraph) -> Bool {
        let live = Set(graph.marks.filter { markStatus($0) != "CANCELLED" }.map(\.id))
        return graph.marks.contains { $0.kind == .run }
            || graph.edges.contains { live.contains($0.sourceMarkId) && live.contains($0.targetMarkId) }
    }

    /// A mark's status as one word: a task's own, and a fold's worst — web's `markStatus`.
    private static func markStatus(_ mark: ProjectGraphMark) -> String {
        if mark.kind == .task { return mark.status ?? "" }
        let counts = mark.statusCounts
        if (counts["FAILED"] ?? 0) > 0 { return "FAILED" }
        if (counts["IN_PROGRESS"] ?? 0) > 0 { return "IN_PROGRESS" }
        if (counts["OPEN"] ?? 0) > 0 { return "OPEN" }
        return "DONE"
    }

    /// The request the owner's own card is drawn from: the default rule's settings, about the seal
    /// standing now, with nothing any coordinator said — no reason, no warnings, no repository the
    /// ready check found (it did not run).
    public static func ownerRequest(settings: ProjectStartSettings, criteriaDigest: String) -> ProjectStartRequest {
        ProjectStartRequest(settings: settings, why: "", criteriaDigest: criteriaDigest)
    }
}

// MARK: - the words: How it runs

extension RunSettings {

    /// How it runs' own words in one UI language, read from the shared catalog; the static members
    /// below are the English ones.
    public struct HowItRunsWords: Sendable {
        public let l10n: OrbitL10n
        public init(_ l10n: OrbitL10n) { self.l10n = l10n }

        public var appliesFromNextTask: String { l10n.t(OrbitL10n.Projects.startRunAppliesFromNextTask) }
        public var save: String { l10n.t(OrbitL10n.Common.save) }
        public var notSaved: String { l10n.t(OrbitL10n.Projects.startRunNotSaved) }
        public var pause: String { l10n.t(OrbitL10n.Projects.startRunPause) }
        public var resume: String { l10n.t(OrbitL10n.Projects.startRunResume) }
        public var notPaused: String { l10n.t(OrbitL10n.Projects.startRunNotPaused) }
        public var notResumed: String { l10n.t(OrbitL10n.Projects.startRunNotResumed) }
        public var notLoaded: String { l10n.t(OrbitL10n.Projects.projectRunSettingsLoadFailed) }
        public var lineDecidedAtStart: String { l10n.t(OrbitL10n.Projects.startRunLineDecidedAtStart) }
        public var lineSuggested: String { l10n.t(OrbitL10n.Projects.startRunLineSuggested) }
        public var guardrailName: String { l10n.t(OrbitL10n.Projects.projectGuardrailName) }
        public var guardrailCommand: String { l10n.t(OrbitL10n.Projects.projectGuardrailCommand) }
    }
    private static let howItRunsEn = HowItRunsWords(OrbitL10n(.en))

    /// The block's head says when what it changes takes hold.
    public static var appliesFromNextTask: String { howItRunsEn.appliesFromNextTask }

    /// The one-line summary How it runs opens with (web's `project-run-settings-summary`):
    /// where the work lands — "A project branch · project/34yca…", "Directly into main", "Not code" —
    /// over how many run at once, "3 tasks at a time" (docs/mocks/all-projects-automatic ②).
    public struct Summary: Equatable, Sendable {
        public let title: String
        public let line: String
    }

    /// The summary for the project as it stands, built from `parts` — the same words the start
    /// receipt's line uses for the line and how many tasks run at once. A line nobody has decided
    /// reads as the start card's sentence for it, or Not code for a project with no repository, as
    /// web's does.
    public static func summary(_ view: ProjectIntegrationView, projectID: String,
                               maxConcurrentTasks: Int?, l10n: OrbitL10n = OrbitL10n(.en)) -> Summary {
        // A folder that is not a git repository: nothing lands, and the line says why.
        if view.folderNotGit {
            return Summary(title: l10n.t(OrbitL10n.Projects.startRunNotGit),
                           line: l10n.t(OrbitL10n.Projects.startRunNotGitHint))
        }
        let branch = view.line == .projectBranch && !(view.ref ?? "").isEmpty
            ? (view.ref ?? "") : (view.defaultProjectBranch ?? "project/\(projectID)")
        // The same two texts `parts` says for the line and how many run at once, in `l10n`.
        let line = view.line == .main
            ? l10n.t(OrbitL10n.Projects.startRunLineMain, ["main": .text(storedMainBranch(view) ?? defaultMainBranch)])
            : branch.isEmpty ? l10n.t(OrbitL10n.Projects.startRunLineProjectBranch) : shortBranch(branch)
        let title: String
        switch view.line {
        case .main?: title = line
        case .projectBranch?: title = "\(l10n.t(OrbitL10n.Projects.startRunLineProjectBranch)) · \(line)"
        default:
            title = (view.repository ?? "").isEmpty ? l10n.t(OrbitL10n.Projects.startRunNotCode)
                : l10n.t(OrbitL10n.Projects.startNoLine)
        }
        return Summary(title: title, line: maxConcurrentTasks.map {
            l10n.t(OrbitL10n.Projects.startRunCountAtATime, ["count": .number($0)])
        } ?? "")
    }
    /// The merge check's editor saves what was typed.
    public static var save: String { howItRunsEn.save }
    /// What a change the doors did not take says, over the door's own message.
    public static var notSaved: String { howItRunsEn.notSaved }
    public static var pause: String { howItRunsEn.pause }
    public static var pauseHint: String { pauseHint(defaultMainBranch) }
    public static func pauseHint(_ main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunPauseHint, ["main": .text(main)])
    }
    public static var resume: String { howItRunsEn.resume }
    public static var notPaused: String { howItRunsEn.notPaused }
    public static var notResumed: String { howItRunsEn.notResumed }
    /// Where the integration read failed, and the block has nothing to draw from.
    public static var notLoaded: String { howItRunsEn.notLoaded }

    /// The integration row of a project nobody has started: where its tasks land is the start's to
    /// decide — "Tasks land on: decided when you start — the coordinator suggests a project branch".
    public static var lineDecidedAtStart: String { howItRunsEn.lineDecidedAtStart }
    public static var lineSuggested: String { howItRunsEn.lineSuggested }

    /// A line as a sentence names it, mid-sentence: "a project branch", "directly into main" — into
    /// the project's main branch, `main`.
    public static func lineInSentence(_ line: IntegrationLine, main: String = defaultMainBranch,
                                      l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        line == .main ? l10n.t(OrbitL10n.Projects.startRunLineInSentenceMain, ["main": .text(main)])
            : l10n.t(OrbitL10n.Projects.startRunLineInSentenceBranch)
    }

    /// The whole of that row, with the coordinator's suggestion once it has asked — directly into the
    /// main branch the start card opens with, `main`.
    public static func undecidedLine(suggested: IntegrationLine?, main: String = defaultMainBranch,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let words = HowItRunsWords(l10n)
        let decided = "\(l10n.t(OrbitL10n.Projects.startRunTasksLandOn)): \(words.lineDecidedAtStart)"
        guard let suggested, suggested != .unknown else { return decided }
        return "\(decided) — \(words.lineSuggested) \(lineInSentence(suggested, main: main, l10n: l10n))"
    }

    /// Why Tasks land on is read-only: the line started integrating — `since` is "2h ago" — and
    /// moving it would orphan what already landed on it. Said under the line on a project with no
    /// Main branch row; one that has the row says `mainBranchLocked` under it instead.
    public static func lineLocked(since: String?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        since.map { l10n.t(OrbitL10n.Projects.startRunLineLockedSince, ["since": .text($0)]) }
            ?? l10n.t(OrbitL10n.Projects.startRunLineLocked)
    }

    /// The same, said under Main branch: the line and its main branch lock together, and the branch
    /// it merges into is the project's own.
    public static func mainBranchLocked(since: String?, main: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        since.map { l10n.t(OrbitL10n.Projects.startRunMainBranchLockedSince, ["since": .text($0), "main": .text(main)]) }
            ?? l10n.t(OrbitL10n.Projects.startRunMainBranchLocked, ["main": .text(main)])
    }

    /// What a paused project says before what pausing does: since when — "Paused 2h ago."
    public static func pausedSince(_ since: String, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(OrbitL10n.Projects.startRunPausedSince, ["since": .text(since)])
    }

    /// The sentence under Pause project / Resume project: since when it is paused, then what a pause
    /// does — or only what it does, for a project that is running. Pausing stops merges into the main
    /// branch the project stands on, `main` — or nothing, for a folder that is not a git repository.
    public static func pauseFootnote(pausedAt: String?, now: Date, main: String = defaultMainBranch,
                                     folderNotGit: Bool = false,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let hint = folderNotGit ? l10n.t(OrbitL10n.Projects.startRunNotGitPauseHint) : pauseHint(main, l10n: l10n)
        guard let pausedAt, let since = RelativeTime.ago(pausedAt, now: now).map(l10n.agoWords) else {
            return hint
        }
        return "\(pausedSince(since, l10n: l10n)) \(hint)"
    }

    /// Whether How it runs is drawn: once the project is started — and for a read that does not say,
    /// which is an older server's project that runs — but never for one nobody has started, whose
    /// settings are the start card's to set.
    public static func shown(started: Bool?) -> Bool {
        started != false
    }

    // MARK: the main branch

    /// The main branch the project stands on, by name — before it is bound to its repository, the
    /// one binding gives it: the owner's last choice there, else main (L6) — and nil for a project
    /// with no repository, which draws no Main branch row. Web's `storedUpstream`.
    public static func storedMainBranch(_ view: ProjectIntegrationView) -> String? {
        guard let repository = view.repository, !repository.isEmpty else { return nil }
        return mainBranchName(view.upstreamRef ?? view.lastMainBranch?.branch)
    }

    /// Near enough to git's rule for a branch name to refuse a typo before the door does (which
    /// takes any `refs/heads/` name without whitespace): no whitespace, no `~ ^ : ? * [` or
    /// backslash, no `..`, no leading `-` or `/`, no trailing `/` or `.lock` — web's `BRANCH_NAME`.
    public static func takesBranchName(_ name: String) -> Bool {
        guard !name.isEmpty, !name.hasPrefix("-"), !name.hasPrefix("/"), !name.contains(".."),
              !name.hasSuffix("/"), !name.hasSuffix(".lock") else { return false }
        return !name.unicodeScalars.contains { $0.properties.isWhitespace || "~^:?*[\\".unicodeScalars.contains($0) }
    }

    /// One row of the Main branch picker: a branch by its name, or a typed name the runner never
    /// reported, offered as itself (`Use “…”`).
    public struct BranchChoice: Equatable, Sendable, Identifiable {
        public let name: String
        /// The row's words: the name, or `Use “name”` for a typed one.
        public let label: String
        /// The branch the owner chose last for the repository, tagged `last chosen`.
        public let lastChosen: Bool
        /// The branch the row stands on now, ticked.
        public let current: Bool
        public var id: String { label }
        public var typed: Bool { label != name }
    }

    /// The picker's rows, filtered by what the reader typed: the branches the runner reported for the
    /// coordination workspace, the remembered one and the current one — each once, in that order —
    /// then, when what was typed is none of them and looks like a branch name, that name offered as
    /// itself. Web's `MainBranchSelect`: one list for the start card and How it runs, so the two
    /// cannot offer different branches.
    public static func branchChoices(branches: ProjectBranchCandidates?, remembered: String?,
                                     current: String, query: String,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> [BranchChoice] {
        var names: [String] = []
        for name in (branches?.names ?? []) + [remembered ?? "", current] where !name.isEmpty && !names.contains(name) {
            names.append(name)
        }
        let typed = query.trimmingCharacters(in: .whitespacesAndNewlines)
        let shown = typed.isEmpty ? names : names.filter { $0.lowercased().contains(typed.lowercased()) }
        var choices = shown.map {
            BranchChoice(name: $0, label: $0, lastChosen: $0 == remembered, current: $0 == current)
        }
        if !typed.isEmpty, !names.contains(typed), takesBranchName(typed) {
            choices.append(BranchChoice(name: typed, label: l10n.t(OrbitL10n.Projects.startRunUseBranch, ["name": .text(typed)]),
                                        lastChosen: false, current: false))
        }
        return choices
    }

    /// The picker's head: whose branches it lists, or — with none reported — that a name is typed.
    public static func branchesHead(_ branches: ProjectBranchCandidates?, l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        branches.map { l10n.t(OrbitL10n.Projects.startRunBranchesIn, ["workspace": .text($0.workspaceName)]) }
            ?? l10n.t(OrbitL10n.Projects.startRunTypeABranch)
    }

    /// Whether the start card says where its main branch came from: while it shows the branch the
    /// owner chose last for this repository — and not once it is changed to another.
    public static func lastChoiceNote(upstream: String?, lastMainBranch: ProjectLastMainBranch?,
                                      l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let lastMainBranch, let upstream, upstream == lastMainBranch.branch else { return nil }
        return l10n.t(OrbitL10n.Projects.startRunLastChoiceFor, ["repository": .text(lastMainBranch.repository)])
    }

    /// What How it runs says under its Main branch row: what the row decides, and that a choice there
    /// is also the repository's next default — or, once the line has started integrating, why the
    /// row can no longer move. Nil for a project with no repository, which has no row.
    public static func mainBranchNote(_ view: ProjectIntegrationView, since: String?,
                                      l10n: OrbitL10n = OrbitL10n(.en)) -> String? {
        guard let repository = view.repository, !repository.isEmpty,
              let main = storedMainBranch(view) else { return nil }
        if view.locked { return mainBranchLocked(since: since, main: main, l10n: l10n) }
        return "\(l10n.t(OrbitL10n.Projects.startRunMainBranchHint)) "
            + l10n.t(OrbitL10n.Projects.startRunMainBranchRemembers, ["repository": .text(repository)])
    }

    // MARK: the writes, one control at a time

    /// The line a press on Tasks land on writes — only while it can still move, and only when it is
    /// a move: sending the value a locked line already holds is refused 409 by the trigger. A line
    /// leaving main takes an agent's delivery back to Orbit's in the same write, which is what the
    /// door asks of it (§10.5 O-L1).
    public static func lineWrite(_ view: ProjectIntegrationView,
                                 to line: IntegrationLine) -> UpdateProjectIntegrationRequest? {
        guard !view.locked, line != .unknown, line != view.line else { return nil }
        let delivery = view.deliveryMode == .agentPush && line != .main ? DeliveryMode.platform : nil
        return UpdateProjectIntegrationRequest(line: line, deliveryMode: delivery)
    }

    /// The way the work reaches main a press on Delivery writes — it does not lock (§10.5 O-L1): only
    /// to a server that reads it, only when it is a move, and the agent's way only on a main line.
    public static func deliveryWrite(_ view: ProjectIntegrationView,
                                     to mode: DeliveryMode) -> UpdateProjectIntegrationRequest? {
        guard let stored = view.deliveryMode, mode != .unknown, mode != stored,
              mode == .platform || view.line == .main else { return nil }
        return UpdateProjectIntegrationRequest(deliveryMode: mode)
    }

    // MARK: Delivery (§10.5 O-L1)

    /// Whether How it runs draws Delivery: a server that predates it reports no mode, and draws no row.
    public static func deliveryShown(_ view: ProjectIntegrationView) -> Bool {
        view.deliveryMode != nil
    }

    /// The way the project's work reaches main as How it runs reads it: the agent's only on a main
    /// line.
    public static func delivery(of view: ProjectIntegrationView) -> DeliveryMode {
        delivery(line: view.line, mode: view.deliveryMode)
    }

    /// Directly into main's hint, for the delivery the project stands on: no merge into main asks
    /// anybody while the agent pushes there (O-L2).
    public static func lineMainHint(_ view: ProjectIntegrationView, main: String,
                                    l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        l10n.t(delivery(of: view) == .agentPush ? OrbitL10n.Projects.startRunLineMainHintAgentPush
                                                 : OrbitL10n.Projects.startRunLineMainHint, ["main": .text(main)])
    }

    /// The Coordinator row's sentence, for the line and the delivery the project stands on — what
    /// the coordinator does with a merge into main depends on both. A server that reports no delivery draws no
    /// Delivery row, so the main line's sentence there keeps its older words, which point at none.
    public static func automaticHint(_ view: ProjectIntegrationView, main: String,
                                     l10n: OrbitL10n = OrbitL10n(.en)) -> String {
        let key = delivery(of: view) == .agentPush ? OrbitL10n.Projects.startRunAutomaticHintAgentPush
            : view.line != .main ? OrbitL10n.Projects.startRunAutomaticHintProjectBranch
            : deliveryShown(view) ? OrbitL10n.Projects.startRunAutomaticHintMain
            : OrbitL10n.Projects.startRunAutomaticHintMainNoDelivery
        return l10n.t(key, ["main": .text(main)])
    }

    /// Whether a press on Delivery may have to ask first (owner decision 2026-11-10): a write that
    /// moves a project Orbit lands for to the agent's way. It asks only when a merge into main is
    /// also live (`mergeLive`), which takes a read this does not make.
    public static func deliveryMayAsk(_ view: ProjectIntegrationView, to mode: DeliveryMode) -> Bool {
        view.deliveryMode == .platform && mode == .agentPush && deliveryWrite(view, to: mode) != nil
    }

    /// A merge into main the owner may still be asked, or has answered and is under way: what the
    /// switch to the agent's way leaves standing. Web's `LIVE_PROMOTION_STATES`.
    public static func mergeLive(_ promotion: ProjectPromotionView?) -> Bool {
        switch promotion?.state {
        case .checking, .ready, .confirmed, .rechecking: return true
        default: return false
        }
    }

    /// The main branch a pick in How it runs writes: only while it can still move (L4 locks it with
    /// the line — sending the value a locked line already holds is refused 409), only for a project
    /// with a repository, and only when it is a move. The owner's choice, and the one their next
    /// project in the repository starts with.
    public static func mainBranchWrite(_ view: ProjectIntegrationView,
                                       to name: String) -> UpdateProjectIntegrationRequest? {
        let name = name.trimmingCharacters(in: .whitespacesAndNewlines)
        guard !view.locked, let stored = storedMainBranch(view), !name.isEmpty, name != stored
        else { return nil }
        return UpdateProjectIntegrationRequest(upstreamRef: mainBranchRef(name))
    }
}
