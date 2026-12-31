package io.orbitd.android.wiki

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Wiki
import java.time.Instant
import java.time.ZoneId

// The Wiki while it has nothing to read (design §12.3.1, mock 41), the web's `lib/wikiStart.ts`: one card of three steps —
// connect the repository, confirm the plan, write the documents — that says what happens next, and at most one thing to
// press. With no wiki at all it is the first step, whose button makes one; with a wiki it reads the same plan state
// Activity reads and says where that state stands on the way to something to read. It keeps nothing of its own: whether it
// is drawn, and what it says, is worked out from the reads every time. Amber waits on the owner, blue is the server at
// work, a tick is done, grey has not come yet. Rules over the reads, not over a page, because the clients draw the same
// card: they are held to `src/shared/src/wiki-start.fixture.json`, which `WikiStartLogicTest` reads where the web reads it.

internal object WikiStartCopy {
    fun title(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startTitle)
    val title: String get() = title(wikiEnL10n)
    fun firstTitle(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startFirstTitle)
    val firstTitle: String get() = firstTitle(wikiEnL10n)
    fun lead(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startLead)
    val lead: String get() = lead(wikiEnL10n)
    fun firstLead(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startFirstLead)
    val firstLead: String get() = firstLead(wikiEnL10n)
    fun connect(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startConnect)
    val connect: String get() = connect(wikiEnL10n)
    fun connectFirst(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startConnectFirst)
    val connectFirst: String get() = connectFirst(wikiEnL10n)
    fun confirm(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startConfirm)
    val confirm: String get() = confirm(wikiEnL10n)
    fun write(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startWrite)
    val write: String get() = write(wikiEnL10n)
    fun connectText(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startConnectText)
    val connectText: String get() = connectText(wikiEnL10n)
    fun connectFirstText(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startConnectFirstText)
    val connectFirstText: String get() = connectFirstText(wikiEnL10n)
    fun noRepository(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startNoRepository)
    val noRepository: String get() = noRepository(wikiEnL10n)
    fun confirmTodo(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startConfirmTodo)
    val confirmTodo: String get() = confirmTodo(wikiEnL10n)
    fun writeTodo(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startWriteTodo)
    val writeTodo: String get() = writeTodo(wikiEnL10n)
    fun connected(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startConnected)
    val connected: String get() = connected(wikiEnL10n)
    fun draftingNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startDraftingNote)
    val draftingNote: String get() = draftingNote(wikiEnL10n)
    fun noPlan(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startNoPlan)
    val noPlan: String get() = noPlan(wikiEnL10n)
    fun notWritten(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startNotWritten)
    val notWritten: String get() = notWritten(wikiEnL10n)
    fun create(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.createWiki)
    val create: String get() = create(wikiEnL10n)
    fun createOpen(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.createWikiOpen)
    val createOpen: String get() = createOpen(wikiEnL10n)
    /** The sheet's answer on the right (mock 41: a sheet form, Cancel on the left, Create on the right). */
    fun createSubmit(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.createAnswer)
    val createSubmit: String get() = createSubmit(wikiEnL10n)
    fun createNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.createNote)
    val createNote: String get() = createNote(wikiEnL10n)
    fun workspaceOffline(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.workspaceOffline)
    val workspaceOffline: String get() = workspaceOffline(wikiEnL10n)
    /** The way to another wiki (docs/wiki-explicit-creation-design.md §3.4): the head picker's last item (board 47: no drawer row). */
    fun newWiki(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.newWiki)
    val newWiki: String get() = newWiki(wikiEnL10n)
    /** On a repository in the Create wiki form that already has a wiki in use: one repository, one wiki. */
    fun hasAWiki(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.hasAWiki)
    val hasAWiki: String get() = hasAWiki(wikiEnL10n)

    /** A done first step: where maintenance reads the repository from. */
    fun readsFrom(workspace: String?, l10n: OrbitL10n = wikiEnL10n) =
        if (workspace.isNullOrEmpty()) connected(l10n) else l10n.t(Wiki.startReadsFrom, mapOf("workspace" to workspace))
    /** A done second step: `v1 confirmed Nov 2 · 34 documents`. */
    fun confirmed(version: Int, day: String?, documents: Int, l10n: OrbitL10n = wikiEnL10n): String {
        val docs = WikiCopy.documentCount(documents, l10n)
        return if (day.isNullOrEmpty()) l10n.t(Wiki.startConfirmed, mapOf("version" to version, "docs" to docs))
        else l10n.t(Wiki.startConfirmedOn, mapOf("version" to version, "day" to day, "docs" to docs))
    }
    /** Under the workspace in the form that makes a wiki: what the wiki will be about, and how it gets there. */
    fun createRepositoryNote(repository: String, l10n: OrbitL10n = wikiEnL10n) =
        l10n.t(Wiki.createRepositoryNote, mapOf("repository" to repository))
    /** The same, of a workspace with no repository. */
    fun createFolderNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.createFolderNote)
    val createFolderNote: String get() = createFolderNote(wikiEnL10n)
    /** Over the workspaces with no repository in the Create wiki form. */
    fun createNoRepository(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.createNoRepository)
    val createNoRepository: String get() = createNoRepository(wikiEnL10n)
    fun draftQueued(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startDraftQueued, mapOf("text" to WikiPlanCopy.queuedText(l10n)))
    val draftQueued: String get() = draftQueued(wikiEnL10n)
    fun drafting(attempt: Int, attempts: Int, ago: String, l10n: OrbitL10n = wikiEnL10n) =
        l10n.t(Wiki.startDraftingAttempt, mapOf("attempt" to attempt, "max" to attempts, "ago" to ago))
    fun draftingSoon(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.startDraftingSoon, mapOf("text" to WikiPlanCopy.writingSoon(l10n)))
    val draftingSoon: String get() = draftingSoon(wikiEnL10n)
}

/** One workspace as the two forms offer it: its id and the words it is listed by, its repository ([WikiStartLogic.repositoryName])
 * and the URL as the workspace records it, and whether its runner is up — false only when that runner is known to be offline.
 * [name] is the workspace's own, without its machine: what a wiki for one with no repository is called. */
internal data class WikiWorkspaceChoice(val id: String, val label: String, val repository: String?, val repoUrl: String?, val online: Boolean,
    val name: String? = null) {
    /** The form's row for it, under [group] where the form lists its repositories. */
    fun option(group: String? = null) = WikiPickerOption(id, label, offline = !online, group = group)
}

internal object WikiStartLogic {
    // MARK: whether it is drawn

    /** Whether the home has nothing to read: no document of the confirmed plan written, and no topic article listed in its
     * place. The first document, or the first article, takes the card away. */
    fun shown(written: Int, topics: Int) = written == 0 && topics == 0

    // MARK: what it says

    enum class StepState { DONE, WAIT, RUN, TODO }
    /** What a step's button does: the two forms on the spot, a draft on the spot, or the page that takes it on. */
    enum class ActionTo { CREATE, SET_UP, DRAFT, PLAN, RUNNERS }
    data class Action(val label: String, val to: ActionTo, val primary: Boolean)
    /** [progress]: writing, how far, and the document being written now. */
    data class Step(val state: StepState, val title: String, val text: String, val note: String? = null,
        val progress: WikiPlanLogic.JobCard.Progress? = null, val action: Action? = null)
    data class Card(val title: String, val lead: String, val steps: List<Step>)
    /** [maintenance]: whether the space's maintenance is on. [readsFrom]: the workspace it reads the repository from, by its
     * label; null while that is not known. [directory]: the confirmed plan's documents, for the writing's count and the
     * document being written. */
    data class Context(val now: Instant, val maintenance: Boolean, val readsFrom: String?, val runnerOnline: Boolean?,
        val directory: WikiDocsDirectory? = null, val zone: ZoneId = ZoneId.systemDefault())

    private fun openPlan(primary: Boolean, l10n: OrbitL10n) = Action(WikiPlanCopy.open(l10n), ActionTo.PLAN, primary)
    private fun viewRunners(l10n: OrbitL10n) = Action(WikiPlanCopy.viewRunners(l10n), ActionTo.RUNNERS, true)
    private fun confirmTodo(l10n: OrbitL10n) = Step(StepState.TODO, WikiStartCopy.confirm(l10n), WikiStartCopy.confirmTodo(l10n))
    private fun writeTodo(l10n: OrbitL10n) = Step(StepState.TODO, WikiStartCopy.write(l10n), WikiStartCopy.writeTodo(l10n))

    /** The second step before a version is confirmed: the draft, wherever it has got to. */
    private fun confirmStep(state: WikiPlanState, context: Context, l10n: OrbitL10n): Step {
        val title = WikiStartCopy.confirm(l10n)
        val open = WikiPlanLogic.openJob(state)
        val failed = WikiPlanLogic.failedJob(state)
        val draft = state.draft
        val look = WikiPlanLogic.look(state, context.runnerOnline)
        fun wait(text: String, action: Action, note: String? = null) = Step(StepState.WAIT, title, text, note, action = action)
        if (look == WikiPlanLogic.Look.HELD && open != null) return wait(WikiPlanLogic.heldText(open, WikiPlanLogic.Held.RUNNER_OFFLINE, l10n), viewRunners(l10n))
        if (look == WikiPlanLogic.Look.DRAFT_FAILED && failed != null) return wait(WikiPlanLogic.draftFailedText(failed, state, l10n), openPlan(true, l10n))
        if (look == WikiPlanLogic.Look.DRAFT_READY && draft != null)
            return wait(WikiPlanLogic.draftReadyText(draft, l10n), openPlan(true, l10n), WikiPlanLogic.draftReadyNote(draft, l10n))
        if (look == WikiPlanLogic.Look.QUEUED) return Step(StepState.RUN, title, WikiStartCopy.draftQueued(l10n), action = openPlan(false, l10n))
        if (look == WikiPlanLogic.Look.DRAFTING && open != null) {
            val text = open.startedAt?.let { WikiStartCopy.drafting(open.attempt ?: 1, open.attemptsMax ?: 3, WikiHealthLogic.ago(it, context.now, l10n), l10n) }
                ?: WikiStartCopy.draftingSoon(l10n)
            return Step(StepState.RUN, title, text, WikiStartCopy.draftingNote(l10n), action = openPlan(false, l10n))
        }
        return wait(WikiStartCopy.noPlan(l10n), Action(WikiPlanCopy.draft(l10n), ActionTo.DRAFT, true), WikiPlanCopy.noteServer(l10n))
    }

    /** The third step, once a version is confirmed: its documents' writing, or that it stopped. */
    private fun writeStep(state: WikiPlanState, context: Context, l10n: OrbitL10n): Step {
        val title = WikiStartCopy.write(l10n)
        val build = WikiPlanLogic.buildJob(state)
        if (build != null && WikiPlanLogic.held(build, context.runnerOnline) != null)
            return Step(StepState.WAIT, title, WikiPlanLogic.heldText(build, WikiPlanLogic.Held.RUNNER_OFFLINE, l10n), action = viewRunners(l10n))
        val card = WikiPlanLogic.jobCard(build ?: WikiPlanLogic.failedBuild(state), context.now, context.runnerOnline, null, true, context.directory, l10n)
            ?: return Step(StepState.WAIT, title, WikiStartCopy.notWritten(l10n), action = openPlan(true, l10n))
        val text = "${card.title} · ${card.text}"
        if (card.look == WikiPlanLogic.JobLook.FAILED) return Step(StepState.WAIT, title, text, action = openPlan(true, l10n))
        return Step(StepState.RUN, title, text, progress = card.progress, action = openPlan(false, l10n))
    }

    /** The card of a wiki with nothing to read. The first step waits while there is no workspace to read the repository
     * through: a job held for one, or no job and maintenance not on. With a version confirmed the second step is done
     * whatever the first says, so a workspace lost later reads as what it is. */
    fun card(state: WikiPlanState, context: Context, l10n: OrbitL10n = wikiEnL10n): Card {
        val held = WikiPlanLogic.held(WikiPlanLogic.openJob(state) ?: WikiPlanLogic.buildJob(state), context.runnerOnline)
        val noPlan = WikiPlanLogic.look(state, context.runnerOnline) == WikiPlanLogic.Look.NO_PLAN
        val connect = (held != null && held != WikiPlanLogic.Held.RUNNER_OFFLINE) || (noPlan && !context.maintenance)
        val confirmed = state.confirmed
        val first = if (connect) Step(StepState.WAIT, WikiStartCopy.connect(l10n), WikiStartCopy.connectText(l10n), action = Action(WikiModeCopy.setUp(l10n), ActionTo.SET_UP, true))
            else Step(StepState.DONE, WikiStartCopy.connect(l10n), WikiStartCopy.readsFrom(context.readsFrom, l10n))
        val second = when {
            confirmed != null -> Step(StepState.DONE, WikiStartCopy.confirm(l10n), WikiStartCopy.confirmed(confirmed.version,
                WikiModeLogic.monthDay(confirmed.confirmedAt.orEmpty(), context.zone, l10n), confirmed.docs.orEmpty().size, l10n))
            connect -> confirmTodo(l10n)
            else -> confirmStep(state, context, l10n)
        }
        val third = if (confirmed != null && !connect) writeStep(state, context, l10n) else writeTodo(l10n)
        return Card(WikiStartCopy.title(l10n), WikiStartCopy.lead(l10n), listOf(first, second, third))
    }

    /** The card of an account with no wiki: the same three steps, the first of which makes one — or, with no workspace to
     * make one from, says so and offers nothing to press. */
    fun firstCard(workspaces: Boolean, l10n: OrbitL10n = wikiEnL10n) = Card(WikiStartCopy.firstTitle(l10n), WikiStartCopy.firstLead(l10n), listOf(
        if (workspaces) Step(StepState.WAIT, WikiStartCopy.connectFirst(l10n), WikiStartCopy.connectFirstText(l10n), action = Action(WikiStartCopy.createOpen(l10n), ActionTo.CREATE, true))
        else Step(StepState.WAIT, WikiStartCopy.connectFirst(l10n), WikiStartCopy.noRepository(l10n)),
        confirmTodo(l10n), writeTodo(l10n)))

    // MARK: the workspaces the two forms offer

    private val scpRemote = Regex("^(?:[^@/\\s]+@)?([^:/\\s]+):(?!/)(\\S+)$")
    private val anyScheme = Regex("^[a-z][a-z0-9+.-]*://", RegexOption.IGNORE_CASE)
    private val schemeRemote = Regex("^[a-z][a-z0-9+.-]*://(?:[^@/]*@)?([^/]*)(.*)$", RegexOption.IGNORE_CASE)
    private val trailingSlashes = Regex("/+$")

    /** A repository as a wiki space names it (`normalizeRepoUrl` on the server, design §2.1): no scheme, user, trailing `/` or
     * `.git`, the scp form read as a path and the host in lower case, so every spelling of one remote is one repository. Null
     * when nothing is left. */
    fun repositoryName(raw: String?): String? {
        var url = raw.orEmpty().trim()
        val scp = scpRemote.find(url)
        if (scp != null && !anyScheme.containsMatchIn(url)) url = "ssh://${scp.groupValues[1]}/${scp.groupValues[2]}"
        schemeRemote.find(url)?.let { url = it.groupValues[1].lowercase() + it.groupValues[2] }
        while (true) {
            val trimmed = url.replace(trailingSlashes, "").removeSuffix(".git")
            if (trimmed == url) return url.ifEmpty { null }
            url = trimmed
        }
    }

    /** What a wiki is called when it is made: its repository's last segment. */
    fun repositoryTitle(repository: String) = repository.split('/').lastOrNull { it.isNotEmpty() } ?: repository

    /** The choices in the order they are offered: every one a draft could start on first, then by name. */
    fun choicesInOrder(choices: List<WikiWorkspaceChoice>) =
        choices.sortedWith(compareByDescending<WikiWorkspaceChoice> { it.online }.thenBy { it.label.lowercase() })

    /** A repository the form that makes a wiki offers, with its workspaces; one that has a wiki already is greyed, not offered. */
    data class RepositoryGroup(val repository: String, val choices: List<WikiWorkspaceChoice>, val hasWiki: Boolean = false)

    /** The repositories the form that makes a wiki groups its workspaces under, by name. A workspace with none is [folderChoices]'.
     * [wikis] are the repositories of the wikis in use (`repoUrlNorm`, not Trash's): their groups are `hasWiki`, since a
     * repository has one wiki (design §3.4) and the server refuses a second with 409 WIKI_SPACE_EXISTS. */
    fun repositoryGroups(choices: List<WikiWorkspaceChoice>, wikis: List<String?> = emptyList()): List<RepositoryGroup> {
        val made = wikis.filterNotNull().filter { it.isNotEmpty() }.toSet()
        return choicesInOrder(choices).filter { !it.repository.isNullOrEmpty() }
            .groupBy { it.repository.orEmpty() }.toSortedMap().map { (repository, rows) -> RepositoryGroup(repository, rows, repository in made) }
    }

    /** The workspaces the form that makes a wiki lets one pick: those of the repositories with no wiki yet. */
    fun createOffered(groups: List<RepositoryGroup>) = groups.filter { !it.hasWiki }.flatMap { it.choices }

    /** A workspace with no repository as the form that makes a wiki lists it; one in a wiki already is greyed, not offered. */
    data class FolderChoice(val choice: WikiWorkspaceChoice, val hasWiki: Boolean)

    /** The workspaces with no repository — a folder that is not a git repository, or one with no remote — each of which can have
     * a wiki of its own. [inWiki] are the workspaces already in a wiki in use (the spaces' `workspaceIds`, in either spelling),
     * greyed for the server's same refusal. */
    fun folderChoices(choices: List<WikiWorkspaceChoice>, inWiki: List<String> = emptyList()): List<FolderChoice> =
        choicesInOrder(choices).filter { it.repository.isNullOrEmpty() }
            .map { choice -> FolderChoice(choice, inWiki.any { sameWikiId(it, choice.id) }) }

    /** What Set up maintenance offers, in order (mock 41): a wiki describes one repository, so only its own workspaces — the
     * ones the Workspaces section lists as in the wiki — and always the one in use ([current]); the workspaces of another
     * repository could only read the wrong code. A wiki with no workspace in it yet offers them all. */
    fun setUpChoices(choices: List<WikiWorkspaceChoice>, members: List<WikiSpaceWorkspaceRow>, current: String?): List<WikiWorkspaceChoice> {
        val inWiki = members.filter { it.inWiki }
        return choicesInOrder(if (inWiki.isEmpty()) choices
            else choices.filter { choice -> sameWikiId(choice.id, current) || inWiki.any { sameWikiId(it.id, choice.id) } })
    }

    /** The workspace a form opens on: the one maintenance already reads from; else the one the reader came from, when its
     * runner is not offline; else the first offered whose runner is not; else the first, since a draft that waits for its
     * runner says so on the card. */
    fun workspaceDefault(choices: List<WikiWorkspaceChoice>, current: String?, from: String?): String? {
        if (!current.isNullOrEmpty()) return current
        val offered = choicesInOrder(choices)
        return (offered.firstOrNull { sameWikiId(it.id, from) && it.online } ?: offered.firstOrNull { it.online } ?: offered.firstOrNull())?.id
    }

    // MARK: the card an agent files for a wiki (WIKI_CREATE, design §3.6)

    /** What a WIKI_CREATE card says it will make: the repository, the filing session's workspace as the forms name it — null
     * when it is not among the workspaces read — whether that workspace's runner is offline, and the maintenance. */
    data class CreateCardFacts(val repository: String?, val readsFrom: String?, val offline: Boolean, val maintenance: String)

    fun createCardFacts(repoUrlNorm: String?, workspaceId: String?, choices: List<WikiWorkspaceChoice>, l10n: OrbitL10n = wikiEnL10n): CreateCardFacts {
        val workspace = workspaceId?.let { id -> choices.firstOrNull { sameWikiId(it.id, id) } }
        return CreateCardFacts(repoUrlNorm, workspace?.label, workspace?.online == false, WikiCreateCardCopy.maintenanceText(l10n))
    }
}

/** The WIKI_CREATE owner-request card's words (docs/wiki-explicit-creation-design.md §3.6, board 46 part 3; web `WIKI_CREATE_*`). */
internal object WikiCreateCardCopy {
    fun repository(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.createRepository)
    val repository: String get() = repository(wikiEnL10n)
    fun readsFrom(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.createReadsFrom)
    val readsFrom: String get() = readsFrom(wikiEnL10n)
    fun maintenance(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.createMaintenance)
    val maintenance: String get() = maintenance(wikiEnL10n)
    fun create(l10n: OrbitL10n = wikiEnL10n) = WikiStartCopy.create(l10n)
    val create: String get() = create(wikiEnL10n)
    fun changeSettings(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.createChangeSettings)
    val changeSettings: String get() = changeSettings(wikiEnL10n)
    fun notHere(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.createNotHere)
    val notHere: String get() = notHere(wikiEnL10n)
    /** The decline of a card with no repository: the button in the reader's language, the reason it sends in English. */
    fun notThisWorkspace(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Sessions.ownerRequestWikiNotThisWorkspace)
    val notThisWorkspace: String get() = notThisWorkspace(wikiEnL10n)
    /** The maintenance a wiki made from the card starts with: the Create wiki form's defaults, on. */
    fun maintenanceText(l10n: OrbitL10n = wikiEnL10n) = WikiMaintenanceSettings.default.let {
        l10n.t(Wiki.createMaintenanceText, mapOf("runs" to WikiModeCopy.runsADay(it.dailyRunLimit, l10n), "days" to (it.lookbackDays ?: 0)))
    }
    val maintenanceText: String get() = maintenanceText(wikiEnL10n)
    /** A DONE card's line: the wiki it made, by name when the answer names it. */
    fun created(name: String?, l10n: OrbitL10n = wikiEnL10n) =
        if (name.isNullOrEmpty()) l10n.t(Wiki.createdWikiUnnamed) else l10n.t(Wiki.createdWiki, mapOf("name" to name))
}
