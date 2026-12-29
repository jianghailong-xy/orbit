import Foundation
import Observation
import OrbitKit

/// The account's projects, behind the Projects section and the drawer's project rows. Owned by
/// `AppModel` and rebuilt per instance, like the other section stores.
///
/// The list is refetched: when the section or the drawer appears, on pull-to-refresh, on a short
/// coalesced nudge after a project changed or a member session or task moved (a task write
/// is what moves a project's lanes), after every write this client makes, and every 15 seconds
/// while loaded: integration jobs can move without changing a task or session. With the control
/// stream live, the nudges carry the changes, and that floor is a minute's safety read
/// (docs/list-freshness-design.md §4 R1), counted from the last read whoever made it. While the app
/// cannot be seen a nudge reads nothing: its read is owed and made once when it is shown (`ListReads`, R3).
@MainActor
@Observable
final class ProjectsModel {
    /// Every project, open and closed, as `GET /projects` answered — newest first.
    private(set) var projects: [ProjectSummary] = []
    /// In a team, what its members share, the reader's own among it.
    private(set) var teamProjects: [ProjectSummary] = []
    /// Which of the two the index lists. It opens on Mine.
    var workScope = WorkScope.mine
    var listed: [ProjectSummary] { workScope == .mine ? projects : teamProjects }
    /// The slimmer open-project summaries, including the session list's stored task progress.
    private(set) var sidebarProjects: [ProjectSummary] = []
    private(set) var loadState = ListLoadState()
    /// When `projects` was last read successfully: the Brief's "Checked … ago", and what its failed
    /// state says the rows were true at.
    private(set) var lastReadAt: Date?
    /// The Brief's per-project reads (contract §13.8), by project storage key: open items for a
    /// project with an owner item or a request, open blockers for one with a USER blocker. Read only
    /// while the Brief is on screen.
    private(set) var briefOpenItems: [String: ProjectOpenItemsView] = [:]
    private(set) var briefBlockers: [String: [ProjectBlocker]] = [:]
    /// Whether one of those reads failed the last time, which leaves the Brief as stale as a failed
    /// list read does (§13.7), and when they had last all answered.
    private(set) var briefReadFailed = false
    @ObservationIgnored private(set) var briefAllReadAt: Date?
    /// Whether a Brief is on screen, so each read of the list reads its rows' words too.
    @ObservationIgnored var briefShown = false

    private let api: APIClient
    /// Handed out from inside view bodies, so reading and filling it must not invalidate them.
    @ObservationIgnored private var details: [String: ProjectDetailModel] = [:]
    /// The nudge's reads, and the floor's cadence (`ListReads`).
    @ObservationIgnored private let reads = ListReads(key: "projects", delay: 2)

    init(baseURL: URL, tokenStore: TokenStore) {
        api = APIClient(baseURL: baseURL, tokenStore: tokenStore)
    }

    /// The store over a transport handed in (the observation tests): the app builds `api` above.
    init(api: APIClient) {
        self.api = api
    }

    /// By either spelling of its id: a link may name the UUID while the list spells it base62.
    func project(_ id: String) -> ProjectSummary? {
        let key = PublicID.storageKey(id)
        return (projects + teamProjects).first { PublicID.storageKey($0.id) == key }
    }

    /// The drawer's project rows: open projects, the ones waiting on the reader first, then the most
    /// recently active — a coordinator's live turns counted beside the fetched task activity.
    func drawerProjects(coordinators: [String: ProjectCoordinatorPulse]) -> [ProjectSummary] {
        ProjectAttention.drawerProjects(projects, coordinators: coordinators)
    }

    func load() async {
        reads.noteRead()
        assignIfChanged(\.loadState, loadState.startingRead())
        async let sidebarRead = api.sidebarProjects()
        do {
            assignIfChanged(\.projects, try await api.projects())
            assignIfChanged(\.loadState, loadState.afterSuccess())
            lastReadAt = Date()
        } catch {
            assignIfChanged(\.loadState, loadState.afterFailure())
        }
        if api.account != nil, let list = try? await api.projects(scope: .team) { assignIfChanged(\.teamProjects, list) }
        if let list = try? await sidebarRead { assignIfChanged(\.sidebarProjects, list) }
        if briefShown, !loadState.lastLoadFailed { await loadBriefReads() }
    }

    /// The words and ids behind the Brief's rows: open items and blockers, read only for the OPEN
    /// projects that have something waiting on the owner. A read that fails keeps its last answer, and
    /// with none the row says its kind's own words (`ProjectsBrief.project`); the Brief says it could
    /// not refresh either way.
    func loadBriefReads() async {
        let open = projects.filter { $0.status == .open }
        let itemReads = open.filter(ProjectsBrief.needsOpenItems).map { project in
            (PublicID.storageKey(project.id), Task { try await api.projectOpenItems(projectID: project.id) })
        }
        let blockerReads = open.filter(ProjectsBrief.needsBlockers).map { project in
            (PublicID.storageKey(project.id), Task { try await api.project(project.id).blockers?.open ?? [] })
        }
        var failed = false
        var items = briefOpenItems.filter { key, _ in itemReads.contains { $0.0 == key } }
        for (key, read) in itemReads {
            do { items[key] = try await read.value } catch { failed = true }
        }
        var blockers = briefBlockers.filter { key, _ in blockerReads.contains { $0.0 == key } }
        for (key, read) in blockerReads {
            do { blockers[key] = try await read.value } catch { failed = true }
        }
        assignIfChanged(\.briefOpenItems, items)
        assignIfChanged(\.briefBlockers, blockers)
        assignIfChanged(\.briefReadFailed, failed)
        if !failed { briefAllReadAt = lastReadAt }
    }

    /// The Brief's input at `now`: every OPEN project with what its reads say waits on the owner.
    func briefInput(now: Date, language: TranslationLanguage?) -> BriefInput {
        let read = (briefReadFailed ? briefAllReadAt : nil) ?? lastReadAt ?? now
        let projects = self.projects.filter { $0.status == .open }.map { project in
            let key = PublicID.storageKey(project.id)
            return ProjectsBrief.project(project, openItems: briefOpenItems[key], blockers: briefBlockers[key],
                                         language: language)
        }
        return BriefInput(projects: projects, now: Self.iso(now), checkedAt: Self.iso(read),
                          refreshFailed: loadState.hasLoaded && (loadState.lastLoadFailed || briefReadFailed),
                          checkedClock: Self.clock.string(from: read))
    }

    private static func iso(_ date: Date) -> String {
        let f = ISO8601DateFormatter()
        f.formatOptions = [.withInternetDateTime, .withFractionalSeconds]
        return f.string(from: date)
    }

    /// The short local clock the failed state names: "18:10".
    private static let clock: DateFormatter = {
        let f = DateFormatter()
        f.locale = Locale(identifier: "en_US_POSIX")
        f.dateFormat = "HH:mm"
        return f
    }()

    /// Called by the app's existing polling task, which stops on sign-out.
    func refreshIfDue(now: Date = Date(), live: Bool = false) async {
        guard loadState.hasLoaded, reads.isDue(at: now, interval: live ? PollSchedule.liveFallback : 15) else { return }
        await load()
        for detail in details.values where detail.isVisible { await detail.load(refreshGraph: false) }
    }

    /// A project or its member changed: refetch shortly, once for a burst. Hidden, owed.
    func nudge() {
        guard loadState.hasLoaded else { return }
        reads.nudge { [weak self] in
            guard let self else { return }
            await self.load()
            for detail in self.details.values where detail.isVisible { await detail.load() }
        }
    }

    /// The one store per project page, kept while the app runs so going back and forth does not
    /// start every page from a spinner.
    func detail(_ id: String) -> ProjectDetailModel {
        let key = PublicID.storageKey(id)
        if let existing = details[key] { return existing }
        let model = ProjectDetailModel(projectID: id, api: api) { [weak self] in
            Task { await self?.load() }
        }
        details[key] = model
        return model
    }
}

/// One project's page: its document, lanes, integration line, open items, coordinator, dependency
/// graph, run queue and tasks.
@MainActor
@Observable
final class ProjectDetailModel {
    let projectID: String

    private(set) var document: ProjectDocument?
    private(set) var panorama: ProjectPanorama?
    private(set) var integration: ProjectIntegrationView?
    /// The integration read failed and there is no earlier answer to draw — what How it runs says
    /// instead of a spinner that never ends.
    private(set) var integrationUnread = false
    private(set) var integrationReadAt: Date?
    private(set) var integrationReadFailed = false
    private(set) var openItems: ProjectOpenItemsView?
    /// A failed first read must not leave the Open items panel spinning or claim there are none.
    private(set) var openItemsUnread = false
    /// The last open-items read failed, whatever an earlier one answered: the page then says it
    /// couldn't check what needs you, never "Nothing needs you" (web's `sayWhenEmpty`).
    private(set) var openItemsReadFailed = false
    private(set) var coordinator: ProjectCoordinatorStatus?
    /// Sealed Agent-First Landing policy (`GET /projects/:id/landing-policy`).
    private(set) var landingPolicy: ProjectLandingPolicy?
    private(set) var landingPolicyUnread = false
    private(set) var graph: ProjectDependencyGraph?
    private(set) var readyQueue: ProjectReadyToRun?
    private(set) var readyQueueUnread = false
    /// What has been asked about work crossing into or out of this project (`ProjectCrossings`),
    /// and whether that read failed with no earlier answer to draw.
    private(set) var crossings: [ProjectCrossing]?
    private(set) var crossingsUnread = false
    /// The crossing an answer is on its way for: its row says so and takes no second press.
    private(set) var answeringCrossing: String?
    /// Run-queue rows a Run press is starting: the row says so until the next read has it running.
    private(set) var starting: Set<String> = []
    private(set) var tasks: [ProjectTaskRow] = []
    private(set) var nextTaskCursor: String?
    private(set) var loadingMoreTasks = false
    /// A load is under way. Observed: the Mac's page waits for it to end before it lands on a Brief
    /// row's anchor (`ProjectDetailView.landOnBriefAnchor`).
    private(set) var refreshing = false
    private(set) var loadState = ListLoadState()
    /// The project is gone (deleted here or elsewhere); the page says so instead of spinning.
    private(set) var missing = false
    /// A write in flight, so its controls do not take a second press.
    private(set) var busy = false
    /// Whether a page is showing this project — what a nudge refreshes.
    var isVisible = false
    /// The criteria's standing — the seal a start confirms — read when the owner's own Start… opens,
    /// and whether that read failed: a card that cannot name the version it confirms offers no press.
    private(set) var confirmation: StandardSetConfirmationStanding?
    private(set) var confirmationUnread = false
    /// At most, as the Stepper has it while the write it will make waits for the presses to stop:
    /// each press moves the number at once, and one write carries where it stopped.
    private(set) var pendingConcurrency: Int?
    @ObservationIgnored private var concurrencyWrite: Task<Void, Never>?

    private let api: APIClient
    /// The reader's language, for the sentences a refused press shows.
    private var l10n: OrbitL10n { OrbitL10n(UiLanguageCache.resolved(for: api.baseURL)) }
    /// Tell the list a write changed what its row says.
    private let onChanged: () -> Void

    init(projectID: String, api: APIClient, onChanged: @escaping () -> Void) {
        self.projectID = projectID
        self.api = api
        self.onChanged = onChanged
    }

    /// Every read the page draws, side by side. The document is the one the page cannot draw
    /// without; the others each leave their own card out when they fail.
    func load(refreshGraph: Bool = true) async {
        guard !refreshing, !loadingMoreTasks else { return }
        refreshing = true
        defer { refreshing = false }
        loadState.begin()
        // Keep these reads concurrent without `async let`: iOS 27's concurrency runtime can abort
        // while tearing down several async-let result buffers in one continuation. Explicit task
        // handles keep each result on its own allocation and preserve the page's parallel reads.
        let documentRead = Task { try await api.project(projectID) }
        let panoramaRead = Task { try await api.projectPanorama(projectID) }
        let integrationRead = Task { try await api.projectIntegration(projectID) }
        let landingPolicyRead = Task { try await api.projectLandingPolicy(projectID) }
        let openItemsRead = Task { try await api.projectOpenItems(projectID: projectID) }
        let coordinatorRead = Task { try await api.projectCoordinatorStatus(projectID) }
        let graphRead: Task<ProjectDependencyGraph, Error>? = refreshGraph
            ? Task { try await api.projectDependencyGraph(projectID) }
            : nil
        let queueRead = Task { try await api.projectReadyToRun(projectID) }
        let tasksRead = Task { try await refreshedTaskWindow(count: max(100, tasks.count)) }
        let crossingsRead = Task { try await api.projectCrossings(projectID: projectID) }
        defer {
            documentRead.cancel()
            panoramaRead.cancel()
            integrationRead.cancel()
            landingPolicyRead.cancel()
            openItemsRead.cancel()
            coordinatorRead.cancel()
            graphRead?.cancel()
            queueRead.cancel()
            tasksRead.cancel()
            crossingsRead.cancel()
        }
        do {
            let fetched = try await documentRead.value
            document = fetched
            missing = false
            loadState.succeed()
        } catch APIError.http(let status, _) where status == 404 {
            missing = true
            loadState.succeed()
        } catch {
            loadState.fail()
        }
        panorama = (try? await panoramaRead.value) ?? panorama
        if let view = try? await integrationRead.value {
            integration = view
            integrationUnread = false
            integrationReadAt = Date()
            integrationReadFailed = false
        } else {
            integrationUnread = integration == nil
            integrationReadFailed = true
        }
        if let policy = try? await landingPolicyRead.value {
            landingPolicy = policy
            landingPolicyUnread = false
        } else {
            landingPolicyUnread = landingPolicy == nil
        }
        if let items = try? await openItemsRead.value {
            openItems = items
            openItemsUnread = false
            openItemsReadFailed = false
        } else {
            openItemsUnread = openItems == nil
            openItemsReadFailed = true
        }
        coordinator = (try? await coordinatorRead.value) ?? coordinator
        if let graphRead {
            graph = (try? await graphRead.value) ?? graph
        }
        if let queue = try? await queueRead.value {
            readyQueue = queue
            readyQueueUnread = false
        } else {
            readyQueueUnread = true
        }
        if let page = try? await tasksRead.value {
            tasks = page.items
            nextTaskCursor = page.nextCursor
        }
        if let rows = try? await crossingsRead.value {
            crossings = rows
            crossingsUnread = false
        } else {
            crossingsUnread = crossings == nil
        }
    }

    /// Refresh every loaded page so a polling tick neither collapses the list nor leaves its tail stale.
    private func refreshedTaskWindow(count: Int) async throws -> ProjectTaskPage {
        var items: [ProjectTaskRow] = []
        var cursor: String?
        repeat {
            let page = try await api.projectTaskPage(projectID, cursor: cursor,
                                                    limit: min(200, count - items.count))
            items += page.items
            cursor = page.nextCursor
        } while items.count < count && cursor != nil
        return ProjectTaskPage(items: items, nextCursor: cursor)
    }

    func loadMoreTasks() async {
        guard let cursor = nextTaskCursor, !loadingMoreTasks, !refreshing else { return }
        loadingMoreTasks = true
        defer { loadingMoreTasks = false }
        guard let page = try? await api.projectTaskPage(projectID, cursor: cursor) else { return }
        let known = Set(tasks.map(\.id))
        tasks += page.items.filter { !known.contains($0.id) }
        nextTaskCursor = page.nextCursor
    }

    /// Record the project done or cancelled, or reopen it. Nil when it went through; otherwise the
    /// sentence to show.
    func setStatus(_ status: ProjectStatus) async -> String? {
        await write(OrbitL10n.Projects.projectNativeStatusChangeFailed) {
            self.document = try await self.api.updateProjectStatus(self.projectID, to: status)
        }
    }

    // MARK: How it runs

    /// The concurrency limit — How it runs' half of the authorization set, fenced on the revision the
    /// page read. Every project is Automatic, so nothing else is written here.
    func updateAuthorization(maxConcurrentTasks: Int? = nil) async -> String? {
        guard let revision = document?.configRevision else {
            return l10n.t(OrbitL10n.Projects.projectNativeNotSavedReload, ["what": .text(RunSettings.notSaved)])
        }
        return await runWrite(RunSettings.notSaved) {
            self.document = try await self.api.updateProjectAuthorization(
                self.projectID, UpdateProjectAuthorizationRequest(maxConcurrentTasks: maxConcurrentTasks,
                                                                  expectedConfigRevision: revision))
        }
    }

    /// One press of At most's Stepper: the number moves now, and the write goes once the presses
    /// stop — one write for a run of presses, rather than a write per press racing the revision the
    /// one before it moved.
    func stepConcurrency(to count: Int, onFailure: @escaping (String) -> Void) {
        pendingConcurrency = count
        concurrencyWrite?.cancel()
        concurrencyWrite = Task { [weak self] in
            try? await Task.sleep(nanoseconds: 700_000_000)
            guard let self, !Task.isCancelled else { return }
            if count != self.document?.maxConcurrentTasks,
               let failure = await self.updateAuthorization(maxConcurrentTasks: count) {
                onFailure(failure)
            }
            if self.pendingConcurrency == count { self.pendingConcurrency = nil }
        }
    }

    /// The line, the merge check or the escalation window (`PATCH /projects/:id/integration`). Nil
    /// when there is nothing to send.
    func updateIntegration(_ body: UpdateProjectIntegrationRequest?) async -> String? {
        guard let body, !body.isEmpty else { return nil }
        return await runWrite(RunSettings.notSaved) {
            self.integration = try await self.api.updateProjectIntegration(self.projectID, body)
        }
    }

    /// Owner-interactive update to the project's sealed landing policy (`PATCH /projects/:id/landing-policy`).
    func updateLandingPolicy(_ body: UpdateProjectLandingPolicyBody) async -> String? {
        guard !body.isEmpty else { return nil }
        return await runWrite(LandingSettingsCopy.policyNotSaved) {
            self.landingPolicy = try await self.api.updateProjectLandingPolicy(self.projectID, body)
        }
    }

    /// The merge into main on offer now, read at the moment a press needs it — nil when there is
    /// none, or when the read fails.
    func currentPromotion() async -> ProjectPromotionView? {
        try? await api.currentPromotion(projectID: projectID)
    }

    /// Retry, on a landing job the server judged timed out (`POST /projects/:id/integration/jobs/
    /// :jobId/retry`): its silent generation ends and the next one is queued. The answer is the line
    /// read again, which the job list redraws from at once; then the page reads everything again,
    /// since the lanes move with it. Throws what the server answered, for the job's row to say.
    func retryIntegrationJob(_ jobID: String) async throws {
        integration = try await api.retryIntegrationJob(projectID, jobID: jobID)
        integrationUnread = false
        integrationReadAt = Date()
        integrationReadFailed = false
        onChanged()
        await load()
    }

    /// "Land without the check" on the landing in flight (§2.4 J-S5): the server stops it and lands
    /// it again with the landing check not run. Then the page reads everything again, so the card
    /// says where the skip stands. Throws what the server answered, for the card to say.
    func skipLandingCheck(_ taskID: String) async throws {
        try await api.skipLandingCheck(projectID, taskID: taskID)
        await load()
    }

    /// Pause project, or Resume project — the owner's, and a press rather than a setting: it stops
    /// the project moving at once, and resuming undoes it.
    func setPaused(_ paused: Bool) async -> String? {
        await runWrite(paused ? RunSettings.notPaused : RunSettings.notResumed) {
            if paused {
                _ = try await self.api.pauseProject(self.projectID)
            } else {
                _ = try await self.api.resumeProject(self.projectID)
            }
        }
    }

    // MARK: the owner's own start

    /// What the owner's own Start… card needs beyond the page's reads: the seal a press confirms.
    func loadStartCard() async {
        do {
            confirmation = try await api.acceptanceConfirmation(projectID: projectID)
            confirmationUnread = false
        } catch {
            confirmationUnread = true
        }
    }

    /// Start the project from the owner's own card — the same door the conversation's card presses,
    /// with no request to answer. Nil when it went through; otherwise what the card says.
    func startProject(_ body: StartProjectRequestBody) async -> String? {
        await runWrite(StartProject.notRecorded) {
            try await self.api.startProject(projectID: self.projectID, body)
        }
    }

    // MARK: the owner's record of done

    /// What "Is this project done?" over the page needs beyond the page's reads: the seal standing
    /// now — what a press names when nobody asked — and when the owner confirmed it.
    private(set) var doneCheck: ProjectDoneCheck?
    private(set) var doneCheckError: String?

    func loadDoneCard() async {
        await loadStartCard()
        do {
            doneCheck = try await api.projectDoneCheck(projectID: projectID)
            doneCheckError = nil
        } catch {
            doneCheckError = APIClient.failureReason(error)
        }
    }

    /// Record the project done from the card over the page (`POST /projects/:id/done`) — the
    /// coordinator's request when it asked, the owner's own record when nobody did. The record, or
    /// what the card says when the door did not take it.
    /// The done cards' words in the reader's language.
    private var doneWords: ProjectDone.Words { ProjectDone.Words(OrbitL10n(UiLanguageCache.resolved(for: api.baseURL))) }

    func recordDone(_ body: ProjectDoneRequestBody) async -> Result<ProjectDoneRecord, ProjectActionError> {
        guard !busy else { return .failure(ProjectActionError(message: doneWords.notRecorded)) }
        busy = true
        defer { busy = false }
        do {
            let record = try await api.recordProjectDone(projectID: projectID, body)
            onChanged()
            await load()
            return .success(record)
        } catch {
            await load()
            return .failure(ProjectActionError(message: APIClient.failureReason(error)))
        }
    }

    /// "Not yet…" on the coordinator's request or Orbit's RECORD_AS_DONE escalation: the note goes
    /// to the coordinator, and the request/escalation ends. Nil when it went through; otherwise the
    /// sentence to show.
    func declineDone(itemID: String?, note: String, sendAsWritten: Bool = false) async -> String? {
        let l10n = self.l10n
        var untranslated: [SessionTranslation.FootPart]? = nil
        let refused = await runWrite(doneWords.notDeclined) {
            do {
                _ = try await self.api.declineProjectDone(projectID: self.projectID, requestID: itemID, note: note,
                                                          sendAsWritten: sendAsWritten)
            } catch {
                untranslated = OwnerCardTranslations.refused(error)
                    ? SessionTranslation.refusedAnswerFoot(after: error, l10n: l10n) : nil
                throw error
            }
        }
        doneDeclineRefusedUntranslated = untranslated
        return untranslated != nil ? nil : refused
    }

    /// The last Not yet… note was refused with 422 TRANSLATION_FAILED and not sent: the line the card
    /// draws (why, then Retry and Send as written), nil otherwise.
    var doneDeclineRefusedUntranslated: [SessionTranslation.FootPart]? = nil

    // MARK: the done card's follow-ups

    /// Move to a follow-up… from the done card over the page. Nil when it moved; otherwise the
    /// door's own words, which the sheet says under its press.
    func moveCriterion(_ criterionKey: String, _ body: MoveCriterionBody) async -> String? {
        await followUpWrite {
            _ = try await self.api.moveCriterion(projectID: self.projectID, criterionKey: criterionKey, body)
        }
    }

    /// The owner's Confirm sheet.
    func confirmCriterion(_ criterionID: String, _ body: ConfirmCriterionBody) async -> String? {
        await followUpWrite {
            try await self.api.confirmCriterion(projectID: self.projectID, criterionID: criterionID, body)
        }
    }

    /// The Confirm sheet's one screenshot, uploaded when it is picked: Confirm sends its id.
    func uploadConfirmationShot(_ data: Data, filename: String, mimeType: String) async throws -> String {
        try await api.uploadAttachment(sessionID: nil, filename: filename, mimeType: mimeType, data: data)
    }

    /// Withdraw, on a criterion's standing confirmation.
    func withdrawConfirmation(_ criterionID: String) async -> String? {
        await followUpWrite {
            try await self.api.withdrawCriterionConfirmation(projectID: self.projectID, criterionID: criterionID)
        }
    }

    /// Run an Agent check of a criterion.
    func startCriterionCheck(_ criterionID: String) async -> String? {
        await followUpWrite {
            try await self.api.startCriterionCheck(projectID: self.projectID, criterionID: criterionID)
        }
    }

    /// "Met by: …": the set restated with one criterion's mode changed. The server's notice when it
    /// held the change for a decision, or the door's refusal.
    func setCriterionMode(_ criterionID: String, _ mode: CriterionSatisfiedBy) async -> (notice: String?, error: String?) {
        guard let criteria = document?.acceptanceCriteriaItems else { return (nil, nil) }
        var notice: String?
        let error = await followUpWrite {
            let answer = try await self.api.setCriteriaModes(
                self.projectID, CriteriaModeBody(criteria: criteria, criterionID: criterionID, mode: mode))
            notice = answer.acceptanceCriteriaHold?.notice
        }
        return (notice, error)
    }

    /// A follow-up's write: the page and the done card's check read again either way, and a
    /// refusal in the door's own words.
    private func followUpWrite(_ body: @escaping () async throws -> Void) async -> String? {
        guard !busy else { return nil }
        busy = true
        defer { busy = false }
        var refused: String?
        do {
            try await body()
            onChanged()
        } catch {
            refused = APIClient.failureReason(error)
        }
        await load()
        if doneCheck != nil || doneCheckError != nil { await loadDoneCard() }
        return refused
    }

    /// Remove the project. Only an empty one can go; the server's refusal says how many tasks it
    /// still holds.
    func delete() async -> String? {
        await write(OrbitL10n.Projects.projectNativeDeleteFailed) {
            try await self.api.deleteProject(self.projectID)
            self.missing = true
        }
    }

    /// Accept (§10.8) work that reached the branch without the owner's confirmation, from the
    /// project page's own card: the item ends ACCEPTED and the re-read drops it. A refusal is said
    /// in the conversation card's headline, over the server's words.
    func acceptOpenItem(_ row: ProjectOpenItemRow) async -> String? {
        await runWrite(ExceptionCards.Words(l10n).notAccepted) {
            try await self.api.acceptOpenItem(projectID: self.projectID, itemID: row.itemId)
        }
    }

    /// Lift the coordinator's pause.
    func resumeFuse(episodeID: String) async -> String? {
        await write(OrbitL10n.Projects.projectNativeFuseResumeFailed) {
            _ = try await self.api.resumeProjectFuse(projectID: self.projectID, episodeID: episodeID)
        }
    }

    /// End a blocker, with the reason the server records beside who gave it.
    func resolveBlocker(_ blockerID: String, reason: String) async -> String? {
        await write(OrbitL10n.Projects.projectNativeBlockerResolveFailed) {
            try await self.api.resolveProjectBlocker(projectID: self.projectID, blockerID: blockerID,
                                                     reason: reason)
        }
    }

    /// Answer a crossing from its row's second press. Nil when the door took it — a yes to a move
    /// has moved the task by then — and the page re-reads, so the row says what the answer left;
    /// otherwise the door's own code and reason, for the row it was given on.
    func decideCrossing(_ crossing: ProjectCrossing,
                        _ decision: ProjectCrossingDecision) async -> ProjectCrossings.Refusal? {
        guard answeringCrossing == nil else { return nil }
        answeringCrossing = crossing.id
        defer { answeringCrossing = nil }
        do {
            try await api.decideProjectCrossing(projectID: projectID, crossing: crossing, decision)
        } catch {
            return ProjectCrossings.refusal(error)
        }
        onChanged()
        await load()
        return nil
    }

    /// Run one ready task from the run queue. The press is named here, once — see
    /// `TasksModel.execute` — and the row says Starting until the reload has it queued or running.
    func run(_ taskID: String) async -> String? {
        let triggerId = PublicID.newToken()
        starting.insert(taskID)
        defer { starting.remove(taskID) }
        return await write(OrbitL10n.Projects.projectNativeTaskStartFailed) {
            try await self.api.executeTask(taskID, triggerId: triggerId)
        }
    }

    /// Lift the pause on the list holding a ready task, so Run is offered for it.
    func resumeList(_ listID: String) async -> String? {
        await write(OrbitL10n.Projects.projectNativeListResumeFailed) {
            try await self.api.resumeTaskList(listID, note: ProjectPage.resumeListNote)
        }
    }

    /// Replace the coordinator conversation with an empty one; the server completes an open one first.
    /// A workspace named opens the new one there (Change workspace's Start a new one there).
    func replaceCoordinator(inWorkspace workspaceID: String? = nil) async -> Result<ProjectCoordinatorOpened, ProjectActionError> {
        busy = true
        defer { busy = false }
        do {
            let opened = try await api.replaceProjectCoordinator(projectID, workspaceID: workspaceID)
            onChanged()
            await load()
            return .success(opened)
        } catch {
            await load()
            return .failure(ProjectActionError(
                message: l10n.t(OrbitL10n.Projects.projectNativeCoordinatorReplaceFailed,
                                ["reason": .text(APIClient.failureReason(error))])))
        }
    }

    /// Resolve-or-create the coordinator conversation. Throws the sentence to show.
    func openCoordinator() async -> Result<ProjectCoordinatorOpened, ProjectActionError> {
        do {
            return .success(try await api.openProjectCoordinator(projectID))
        } catch {
            return .failure(ProjectActionError(
                message: l10n.t(OrbitL10n.Projects.projectNativeCoordinatorOpenFailed,
                                ["reason": .text(APIClient.failureReason(error))])))
        }
    }

    /// `write`, for the presses whose refusal the browser says in a sentence of its own — "These
    /// settings were not saved", "The project was not paused" — over the door's own message.
    private func runWrite(_ refused: String, _ body: @escaping () async throws -> Void) async -> String? {
        guard !busy else { return nil }
        busy = true
        defer { busy = false }
        do {
            try await body()
            onChanged()
            await load()
            return nil
        } catch {
            await load()
            return l10n.t(OrbitL10n.Projects.projectNativeNotDone,
                          ["what": .text(refused), "reason": .text(APIClient.failureReason(error))])
        }
    }

    /// `key` is the catalog's "Couldn't …: {reason}." for the press.
    private func write(_ key: String, _ body: @escaping () async throws -> Void) async -> String? {
        guard !busy else { return nil }
        busy = true
        defer { busy = false }
        do {
            try await body()
            onChanged()
            await load()
            return nil
        } catch {
            await load()
            return l10n.t(key, ["reason": .text(APIClient.failureReason(error))])
        }
    }
}

/// A press on the project page that did not go through, in words.
struct ProjectActionError: Error {
    let message: String
}
