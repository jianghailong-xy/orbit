package io.orbitd.android.wiki

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Wiki
import io.orbitd.android.core.teams.TeamAccounts
import java.time.Instant
import java.time.ZoneId
import java.util.UUID
import kotlinx.serialization.json.*

// The plan pages' words and readings, ported from OrbitKit `WikiPlanCopy` / `WikiPlanLogic`. Two shapes of a
// plan, as there: a stored version is read back with ids and positions, and read into `Shown` for the page. An
// owner's edit goes the other way, in the draft's shape — never as it was read back.

internal object WikiPlanCopy {
    fun title(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.directoryPlan)
    val title: String get() = title(wikiEnL10n)
    fun redraft(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planRedraft)
    val redraft: String get() = redraft(wikiEnL10n)
    fun confirm(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planConfirm)
    val confirm: String get() = confirm(wikiEnL10n)
    fun draft(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planDraft)
    val draft: String get() = draft(wikiEnL10n)
    fun open(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planOpen)
    val open: String get() = open(wikiEnL10n)
    fun edit(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planEdit)
    val edit: String get() = edit(wikiEnL10n)
    fun accept(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planAccept)
    val accept: String get() = accept(wikiEnL10n)
    fun reject(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planReject)
    val reject: String get() = reject(wikiEnL10n)
    fun cancel(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.cancel)
    val cancel: String get() = cancel(wikiEnL10n)
    fun viewRun(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planViewRun)
    val viewRun: String get() = viewRun(wikiEnL10n)
    fun setUp(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planSetUp)
    val setUp: String get() = setUp(wikiEnL10n)
    fun viewRunners(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planViewRunners)
    val viewRunners: String get() = viewRunners(wikiEnL10n)
    fun none(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planNone)
    val none: String get() = none(wikiEnL10n)
    fun emptyTitle(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planEmptyTitle)
    val emptyTitle: String get() = emptyTitle(wikiEnL10n)
    fun documents(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planDocuments)
    val documents: String get() = documents(wikiEnL10n)
    fun inForce(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planInForce)
    val inForce: String get() = inForce(wikiEnL10n)
    fun queued(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planQueued)
    val queued: String get() = queued(wikiEnL10n)
    fun drafting(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planDrafting)
    val drafting: String get() = drafting(wikiEnL10n)
    fun held(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planHeld)
    val held: String get() = held(wikiEnL10n)
    fun ready(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planReady)
    val ready: String get() = ready(wikiEnL10n)
    fun passed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planPassed)
    val passed: String get() = passed(wikiEnL10n)
    fun writing(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planWriting)
    val writing: String get() = writing(wikiEnL10n)
    fun writingNow(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planWritingNow)
    val writingNow: String get() = writingNow(wikiEnL10n)
    fun jobFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planJobFailed)
    val jobFailed: String get() = jobFailed(wikiEnL10n)
    fun redraftFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planRedraftFailed)
    val redraftFailed: String get() = redraftFailed(wikiEnL10n)
    fun buildFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planBuildFailed)
    val buildFailed: String get() = buildFailed(wikiEnL10n)
    fun queuedText(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planQueuedText)
    val queuedText: String get() = queuedText(wikiEnL10n)
    fun writingSoon(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planWritingSoon)
    val writingSoon: String get() = writingSoon(wikiEnL10n)
    fun question(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.docQuestion)
    val question: String get() = question(wikiEnL10n)
    fun writtenFor(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.docWrittenFor)
    val writtenFor: String get() = writtenFor(wikiEnL10n)
    fun covers(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.docCovers)
    val covers: String get() = covers(wikiEnL10n)
    fun notCovered(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.docNotCovered)
    val notCovered: String get() = notCovered(wikiEnL10n)
    fun length(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planLength)
    val length: String get() = length(wikiEnL10n)
    fun protected(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planProtected)
    val protected: String get() = protected(wikiEnL10n)
    fun drawsOn(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planDrawsOn)
    val drawsOn: String get() = drawsOn(wikiEnL10n)
    fun sections(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planSections)
    val sections: String get() = sections(wikiEnL10n)
    fun protectedNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planProtectedNote)
    val protectedNote: String get() = protectedNote(wikiEnL10n)
    fun notProtectedNote(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planNotProtectedNote)
    val notProtectedNote: String get() = notProtectedNote(wikiEnL10n)
    fun sourceDocs(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planSourceDocs)
    val sourceDocs: String get() = sourceDocs(wikiEnL10n)
    fun sourceCode(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planSourceCode)
    val sourceCode: String get() = sourceCode(wikiEnL10n)
    fun sourceContracts(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planSourceContracts)
    val sourceContracts: String get() = sourceContracts(wikiEnL10n)
    fun sourceSessions(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planSourceSessionsShort)
    val sourceSessions: String get() = sourceSessions(wikiEnL10n)
    fun sessionProjects(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planSessionProjects)
    val sessionProjects: String get() = sessionProjects(wikiEnL10n)
    fun sessionTime(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planSessionTime)
    val sessionTime: String get() = sessionTime(wikiEnL10n)
    fun sessionKeywords(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planSessionKeywords)
    val sessionKeywords: String get() = sessionKeywords(wikiEnL10n)
    fun sessionAnchors(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planSessionAnchors)
    val sessionAnchors: String get() = sessionAnchors(wikiEnL10n)
    fun sessionKinds(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planSessionKinds)
    val sessionKinds: String get() = sessionKinds(wikiEnL10n)
    fun sessionTopics(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planSessionTopics)
    val sessionTopics: String get() = sessionTopics(wikiEnL10n)
    fun sessionEvidence(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planSessionEvidence)
    val sessionEvidence: String get() = sessionEvidence(wikiEnL10n)
    fun found(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planFound)
    val found: String get() = found(wikiEnL10n)
    fun notFound(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planNotFound)
    val notFound: String get() = notFound(wikiEnL10n)
    fun changes(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planChanges)
    val changes: String get() = changes(wikiEnL10n)
    fun proposedBy(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planProposedBy)
    val proposedBy: String get() = proposedBy(wikiEnL10n)
    fun why(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planWhy)
    val why: String get() = why(wikiEnL10n)
    fun change(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planChange)
    val change: String get() = change(wikiEnL10n)
    fun sources(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planSources)
    val sources: String get() = sources(wikiEnL10n)
    fun from(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planFrom)
    val from: String get() = from(wikiEnL10n)
    fun check(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planCheck)
    val check: String get() = check(wikiEnL10n)
    fun changeRejected(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planChangeRejected)
    val changeRejected: String get() = changeRejected(wikiEnL10n)
    fun redraftAsked(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planRedraftAsked)
    val redraftAsked: String get() = redraftAsked(wikiEnL10n)
    fun redraftAlready(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planRedraftAlready)
    val redraftAlready: String get() = redraftAlready(wikiEnL10n)
    fun acceptRefused(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planAcceptRefused)
    val acceptRefused: String get() = acceptRefused(wikiEnL10n)
    fun redraftTitle(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planRedraftTitle)
    val redraftTitle: String get() = redraftTitle(wikiEnL10n)
    fun redraftGo(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planRedraftGo)
    val redraftGo: String get() = redraftGo(wikiEnL10n)
    fun redraftPlaceholder(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planRedraftPlaceholder)
    val redraftPlaceholder: String get() = redraftPlaceholder(wikiEnL10n)
    fun more(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.more)
    val more: String get() = more(wikiEnL10n)
    fun startOver(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planStartOver)
    val startOver: String get() = startOver(wikiEnL10n)
    fun startOverTitle(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planStartOverTitle)
    val startOverTitle: String get() = startOverTitle(wikiEnL10n)
    fun startOverGo(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planStartOverGo)
    val startOverGo: String get() = startOverGo(wikiEnL10n)
    fun editTitleField(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planEditTitleField)
    val editTitleField: String get() = editTitleField(wikiEnL10n)
    fun editKind(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planEditKind)
    val editKind: String get() = editKind(wikiEnL10n)
    fun protectedSwitch(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planProtectedSwitch)
    val protectedSwitch: String get() = protectedSwitch(wikiEnL10n)
    fun addSection(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planAddSection)
    val addSection: String get() = addSection(wikiEnL10n)
    fun saveDraft(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planSaveDraft)
    val saveDraft: String get() = saveDraft(wikiEnL10n)
    const val refsShownPhone = 3
    const val factsShown = 2
    const val newSectionLength = 500

    fun versionLabel(version: Int) = "v$version"

    fun drafterServer(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planDrafterServer)
    val drafterServer: String get() = drafterServer(wikiEnL10n)
    fun emptyText(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planEmptyText)
    val emptyText: String get() = emptyText(wikiEnL10n)
    fun noteServer(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planNoteServer)
    val noteServer: String get() = noteServer(wikiEnL10n)
    fun emptyNoteServer(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planEmptyNoteServer)
    val emptyNoteServer: String get() = emptyNoteServer(wikiEnL10n)
    fun startOverText(version: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planStartOverText, mapOf("version" to version.toString()))
    fun chars(length: WikiPlanRange, l10n: OrbitL10n = wikiEnL10n) = if (length.min == length.max)
        l10n.t(Wiki.planCharsExact, mapOf("count" to WikiArticleCopy.count(length.min, l10n)))
    else l10n.t(Wiki.planCharsRange, mapOf("min" to WikiArticleCopy.count(length.min, l10n), "max" to WikiArticleCopy.count(length.max, l10n)))
    fun sectionChars(n: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planSectionChars, mapOf("count" to WikiArticleCopy.count(n, l10n)))
    fun notFoundCount(n: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planNotFoundCount, mapOf("count" to WikiArticleCopy.count(n, l10n)))
    fun changeCount(n: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planChangeCount, mapOf("count" to n, "formatted" to WikiArticleCopy.count(n, l10n)))
    fun andMore(n: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planAndMore, mapOf("count" to WikiArticleCopy.count(n, l10n)))
    fun saveNote(next: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planSaveNote, mapOf("next" to next.toString()))
    fun editTitle(number: String, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planEditTitle, mapOf("number" to number))
    fun confirmed(version: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planConfirmed, mapOf("version" to version.toString()))
    fun changeAdded(version: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planChangeAdded, mapOf("version" to version.toString()))
    fun draftSaved(version: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planDraftSaved, mapOf("version" to version.toString()))
    fun acceptedNotConfirmed(version: Int, why: String, l10n: OrbitL10n = wikiEnL10n) =
        l10n.t(Wiki.planAcceptedNotConfirmed, mapOf("version" to version.toString(), "why" to why))
    fun moveUp(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planMoveUp)
    val moveUp: String get() = moveUp(wikiEnL10n)
    fun moveDown(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.planMoveDown)
    val moveDown: String get() = moveDown(wikiEnL10n)
    fun protectedKept(numbers: List<String>, l10n: OrbitL10n = wikiEnL10n) =
        l10n.t(Wiki.planProtectedKept, mapOf("numbers" to numbers.joinToString(" · ")))
    fun time(since: String?, until: String?, l10n: OrbitL10n = wikiEnL10n) =
        if (since == null && until == null) l10n.t(Wiki.planTimeAny)
        else "${since ?: l10n.t(Wiki.planTimeStart)} → ${until ?: l10n.t(Wiki.planTimeNow)}"
    fun redraftNote(from: Pair<Int, Boolean>?, l10n: OrbitL10n = wikiEnL10n): String = when {
        from == null -> l10n.t(Wiki.planRedraftNote)
        from.second -> l10n.t(Wiki.planRedraftNoteInForce, mapOf("version" to from.first.toString()))
        else -> l10n.t(Wiki.planRedraftNoteDraft, mapOf("version" to from.first.toString()))
    }
    fun missWhy(kind: String, l10n: OrbitL10n = wikiEnL10n) = when (kind) {
        "file" -> l10n.t(Wiki.planMissFile); "contract" -> l10n.t(Wiki.planMissContract)
        "docSection" -> l10n.t(Wiki.planMissDocSection); "symbol" -> l10n.t(Wiki.planMissSymbol); else -> ""
    }
}

internal object WikiPlanLogic {
    private fun counted(key: String, n: Int, l10n: OrbitL10n) = l10n.t(key, mapOf("count" to n, "formatted" to WikiArticleCopy.count(n, l10n)))

    enum class PageSection { CRUMB, TITLE, META, ACTIONS, JOB, GATE, CHANGES, DOCUMENTS }
    enum class DocSection { CRUMB, TITLE, META, FIELDS, SECTIONS }
    enum class SectionSection { CRUMB, TITLE, META, COVERS, SOURCES }
    enum class ChangePart { HEAD, TITLE, WHY, CHANGE, SOURCES, FROM, CHECK, ACTIONS }

    data class ShownProject(val id: String?, val title: String)
    data class ShownSessions(val projects: List<ShownProject>, val since: String?, val until: String?, val keywords: List<String>,
        val anchorPaths: List<String>, val entryKinds: List<String>, val topics: List<String>, val evidence: String)
    data class ShownDocSource(val path: String, val section: String?)
    data class ShownCodeSource(val path: String, val symbols: List<String>)
    data class ShownSources(val docs: List<ShownDocSource>, val code: List<ShownCodeSource>, val contracts: List<String>, val sessions: ShownSessions?)
    data class ShownSection(val key: String?, val title: String, val kind: String, val covers: String, val length: Int, val sources: ShownSources)
    data class ShownScopeOut(val text: String, val docs: List<String>)
    data class ShownDoc(val index: Int, val number: String, val slug: String, val category: String, val title: String, val question: String,
        val audience: List<String>, val scopeIn: List<String>, val scopeOut: List<ShownScopeOut>, val length: WikiPlanRange,
        val protected: Boolean, val sections: List<ShownSection>, val stored: WikiPlanDoc?)
    data class ShownCategory(val key: String, val number: Int, val title: String, val question: String, val forAgents: Boolean, val docs: List<ShownDoc>)
    enum class ShownStatus {
        DRAFT, CONFIRMED, SUPERSEDED;
        fun label(l10n: OrbitL10n = wikiEnL10n): String = when (this) {
            DRAFT -> l10n.t(Wiki.planStatusDraft)
            CONFIRMED -> l10n.t(Wiki.planStatusConfirmed)
            SUPERSEDED -> l10n.t(Wiki.planStatusSuperseded)
        }
        val label: String get() = label(wikiEnL10n)
    }
    data class Shown(val version: Int, val status: ShownStatus, val origin: String, val baseVersion: Int?, val proposalId: String?,
        val categories: List<ShownCategory>, val docs: List<ShownDoc>, val target: WikiPlanRange, val gate: WikiPlanGateReport?,
        val repoCheck: WikiPlanRepoCheck?, val model: String?, val createdAt: String?, val confirmedAt: String?,
        val confirmedByUserId: String? = null)

    private class DocRow(val index: Int, val slug: String, val category: String, val title: String, val question: String,
        val audience: List<String>, val scopeIn: List<String>, val scopeOut: List<ShownScopeOut>, val length: WikiPlanRange,
        val protected: Boolean, val sections: List<ShownSection>, val stored: WikiPlanDoc?)
    private class CategoryRow(val key: String, val title: String, val question: String, val forAgents: Boolean)

    private fun numbered(categories: List<CategoryRow>, rows: List<DocRow>): Pair<List<ShownCategory>, List<ShownDoc>> {
        val numberOf = mutableMapOf<String, Int>()
        categories.forEachIndexed { i, category -> numberOf.putIfAbsent(category.key, i + 1) }
        val placed = mutableMapOf<String, Int>()
        val docs = rows.map { row ->
            val n = numberOf[row.category]
            val number = if (n == null) "—" else { placed[row.category] = (placed[row.category] ?: 0) + 1; "$n.${placed.getValue(row.category)}" }
            ShownDoc(row.index, number, row.slug, row.category, row.title, row.question, row.audience, row.scopeIn, row.scopeOut, row.length,
                row.protected, row.sections, row.stored)
        }
        val shownCategories = categories.mapIndexed { i, category ->
            ShownCategory(category.key, i + 1, category.title.ifEmpty { category.key }, category.question, category.forAgents,
                docs.filter { it.category == category.key && numberOf[category.key] == i + 1 })
        }
        return shownCategories to docs
    }
    private fun sessionsOf(sessions: WikiPlanSessionCondition?): ShownSessions? = sessions?.let {
        ShownSessions(it.projects.orEmpty().map { p -> ShownProject(p.id, p.title ?: p.id) }, it.since, it.until, it.keywords.orEmpty(),
            it.anchorPaths.orEmpty(), it.entryKinds.orEmpty(), it.topics.orEmpty(), it.evidence ?: "")
    }
    private fun shownStatus(status: String) = when (status) { "confirmed" -> ShownStatus.CONFIRMED; "superseded" -> ShownStatus.SUPERSEDED; else -> ShownStatus.DRAFT }

    fun fromVersion(version: WikiPlanVersion): Shown {
        val rows = version.docs.orEmpty().mapIndexed { index, doc ->
            DocRow(index, doc.slug, doc.category, doc.title, doc.question ?: "", doc.audience.orEmpty(), doc.scopeIn.orEmpty(),
                doc.scopeOut.orEmpty().map { ShownScopeOut(it.text, it.docs.orEmpty()) }, doc.length ?: WikiPlanRange(0, 0), doc.protected ?: false,
                doc.sections.orEmpty().map { section ->
                    ShownSection(section.key, section.title, section.kind, section.covers ?: "", section.length ?: 0,
                        ShownSources(section.sources?.docs.orEmpty().map { ShownDocSource(it.path, it.section) },
                            section.sources?.code.orEmpty().map { ShownCodeSource(it.path, it.symbols.orEmpty()) },
                            section.sources?.contracts.orEmpty().map { it.path }, sessionsOf(section.sources?.sessions)))
                }, doc)
        }
        val categories = version.categories.orEmpty().map { CategoryRow(it.key, it.title ?: it.key, it.question ?: "", it.forAgents ?: false) }
        val (shownCategories, docs) = numbered(categories, rows)
        return Shown(version.version, shownStatus(version.status), version.origin ?: "maintenance", version.baseVersion, version.proposalId,
            shownCategories, docs, version.target ?: WikiPlanRange(20, 35), version.gate, version.repoCheck, version.model,
            version.createdAt, version.confirmedAt, version.confirmedByUserId)
    }

    fun newest(state: WikiPlanState) = state.draft ?: state.confirmed
    fun redraftReady(state: WikiPlanState, words: String) = newest(state) == null || words.isNotBlank()
    fun redraftWords(state: WikiPlanState) = failedJob(state)?.instructions.orEmpty()
    fun startOver(state: WikiPlanState): Int? = if (openJob(state) == null) newest(state)?.version else null
    fun failedJob(state: WikiPlanState): WikiPlanJob? {
        val job = state.job ?: return null
        if (job.state != "failed" || job.kind == "build") return null
        val made = RelativeTime.parse(newest(state)?.createdAt); val asked = RelativeTime.parse(job.requestedAt)
        if (made != null && asked != null && made > asked) return null
        return job
    }
    private val openStates = setOf("queued", "held", "running")
    fun openJob(state: WikiPlanState): WikiPlanJob? = state.job?.takeIf { it.kind != "build" && it.state in openStates }
    fun nextVersion(state: WikiPlanState) = maxOf(state.confirmed?.version ?: 0, state.draft?.version ?: 0) + 1
    fun defaultShown(state: WikiPlanState): Shown? {
        state.draft?.let { return fromVersion(it) }
        state.confirmed?.let { return fromVersion(it) }
        return null
    }
    fun base(shown: Shown, state: WikiPlanState): Shown? = if (shown.status == ShownStatus.DRAFT) state.confirmed?.let(::fromVersion) else null

    private fun counts(shown: Shown, l10n: OrbitL10n): String {
        val sections = shown.docs.sumOf { it.sections.size }
        return "${counted(Wiki.categoryCount, shown.categories.size, l10n)} · ${counted(Wiki.documentCount, shown.docs.size, l10n)} · " +
            counted(Wiki.sectionCount, sections, l10n)
    }
    fun meta(shown: Shown, job: WikiPlanJob?, docs: Pair<Int, Int>?, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = wikiEnL10n,
        reader: TeamAccounts.Reader? = null): List<String> = when (shown.status) {
        ShownStatus.CONFIRMED -> buildList {
            val day = shown.confirmedAt?.let { WikiModeLogic.monthDay(it, zone, l10n) }
            val byMaintenance = shown.origin == "maintenance" && shown.proposalId != null
            val name = reader?.decidedBy(shown.confirmedByUserId, l10n)
            add(
                if (byMaintenance) {
                    if (day != null) l10n.t(Wiki.planConfirmedOnByMaintenance, mapOf("day" to day)) else l10n.t(Wiki.planConfirmedByMaintenance)
                } else if (name != null) {
                    if (day != null) l10n.t(Wiki.planConfirmedOnByMember, mapOf("name" to name, "day" to day))
                    else l10n.t(Wiki.planConfirmedByMember, mapOf("name" to name))
                } else {
                    if (day != null) l10n.t(Wiki.planConfirmedOnByYou, mapOf("day" to day)) else l10n.t(Wiki.planConfirmedByYou)
                },
            )
            add(counts(shown, l10n))
            if (docs != null && docs.first < docs.second) add(l10n.t(Wiki.planDocsWrittenProgress, mapOf(
                "written" to WikiArticleCopy.count(docs.first, l10n),
                "left" to WikiArticleCopy.count(docs.second - docs.first, l10n),
            )))
        }
        ShownStatus.SUPERSEDED -> listOf(
            l10n.t(Wiki.planSupersededMade, mapOf("when" to (WikiDocCopy.monthDayTime(shown.createdAt, zone, l10n) ?: ""))),
            counts(shown, l10n),
        )
        else -> buildList {
            val asked = job?.trigger == "owner"
            if (shown.origin == "owner") add(if (shown.proposalId != null)
                l10n.t(if (reader?.decidedBy(null, l10n) != null) Wiki.planOriginAcceptedByMember else Wiki.planOriginAccepted, mapOf("base" to (shown.baseVersion ?: 0).toString()))
            else l10n.t(Wiki.planOriginEdit, mapOf("base" to (shown.baseVersion ?: 0).toString())))
            else if (shown.baseVersion != null) add(if (asked)
                l10n.t(Wiki.planOriginRedraftedAsked, mapOf("base" to shown.baseVersion.toString()))
            else l10n.t(Wiki.planOriginRedrafted, mapOf("base" to shown.baseVersion.toString())))
            else add(if (asked) l10n.t(Wiki.planOriginFirstDraftAsked) else l10n.t(Wiki.planOriginFirstDraft))
            val made = listOfNotNull(shown.model, WikiDocCopy.monthDayTime(shown.createdAt, zone, l10n)).joinToString(" · ")
            if (made.isNotEmpty()) add(made)
            add(counts(shown, l10n))
        }
    }
    data class VersionRow(val version: Int, val status: ShownStatus, val note: String)
    fun versionRows(versions: List<WikiPlanVersionSummary>, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = wikiEnL10n,
        reader: TeamAccounts.Reader? = null): List<VersionRow> {
        val rows = versions.map { row ->
            val at = WikiDocCopy.monthDayTime(row.confirmedAt ?: row.createdAt, zone, l10n) ?: ""
            // A version an Automatic space's maintenance made from a proposal and confirmed itself (`wikiPlanByMaintenance`).
            val byMaintenance = row.origin == "maintenance" && row.proposalId != null
            val made = if (byMaintenance) l10n.t(Wiki.planVerMaintenanceAccepted)
                else if (row.origin == "owner") (if (row.proposalId != null) l10n.t(Wiki.planVerAccepted) else l10n.t(Wiki.planVerEdit))
                else if (row.baseVersion != null) l10n.t(Wiki.planVerRedraft) else l10n.t(Wiki.planVerFirstDraft)
            val status = shownStatus(row.status)
            val note = when (status) {
                ShownStatus.CONFIRMED -> if (byMaintenance) l10n.t(Wiki.planVerConfirmedByMaintenance, mapOf("at" to at))
                    else reader?.decidedBy(row.confirmedByUserId, l10n)?.let { l10n.t(Wiki.planVerConfirmedByMember, mapOf("name" to it, "at" to at)) }
                        ?: l10n.t(Wiki.planVerConfirmed, mapOf("at" to at))
                ShownStatus.DRAFT -> l10n.t(Wiki.planVerWaiting, mapOf("made" to made, "at" to at))
                else -> "$made · $at"
            }
            VersionRow(row.version, status, note)
        }
        return rows.sortedByDescending { it.version }
    }
    fun jobHead(job: WikiPlanJob, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = wikiEnL10n): String {
        val what = if (job.kind == "revise") l10n.t(Wiki.planVerRedraft) else l10n.t(Wiki.planVerFirstDraft)
        if (job.trigger == "space_created") return l10n.t(Wiki.planJobHeadSpaceCreated, mapOf("what" to what))
        return l10n.t(Wiki.planJobHeadAsked, mapOf("what" to what, "when" to (WikiDocCopy.monthDayTime(job.requestedAt, zone, l10n) ?: "")))
    }

    enum class Held { NO_MAINTENANCE_WORKSPACE, MAINTENANCE_PROVIDER_UNUSABLE, RUNNER_OFFLINE }
    fun heldText(held: Held, l10n: OrbitL10n = wikiEnL10n) = when (held) {
        Held.NO_MAINTENANCE_WORKSPACE -> l10n.t(Wiki.planHeldNoWorkspace)
        Held.MAINTENANCE_PROVIDER_UNUSABLE -> l10n.t(Wiki.planHeldProvider)
        Held.RUNNER_OFFLINE -> l10n.t(Wiki.planHeldRunnerOffline)
    }
    fun buildHeldText(held: Held, l10n: OrbitL10n = wikiEnL10n) = when (held) {
        Held.NO_MAINTENANCE_WORKSPACE -> l10n.t(Wiki.planBuildHeldNoWorkspace)
        Held.MAINTENANCE_PROVIDER_UNUSABLE -> l10n.t(Wiki.planBuildHeldProvider)
        Held.RUNNER_OFFLINE -> l10n.t(Wiki.planBuildHeldRunnerOffline)
    }
    fun heldText(job: WikiPlanJob, held: Held, l10n: OrbitL10n = wikiEnL10n) =
        if (job.kind == "build") buildHeldText(held, l10n) else heldText(held, l10n)
    fun held(job: WikiPlanJob?, runnerOnline: Boolean?): Held? {
        job ?: return null
        if (job.state == "held") return if (job.held?.reason == "maintenance_provider_unusable") Held.MAINTENANCE_PROVIDER_UNUSABLE else Held.NO_MAINTENANCE_WORKSPACE
        if ((job.state == "running" || job.state == "queued") && job.startedAt == null && runnerOnline == false) return Held.RUNNER_OFFLINE
        return null
    }
    fun buildJob(state: WikiPlanState): WikiPlanJob? = state.job?.takeIf { it.kind == "build" && it.state in openStates }
    fun failedBuild(state: WikiPlanState): WikiPlanJob? =
        state.job?.takeIf { it.kind == "build" && it.state == "failed" && state.confirmed != null && it.version == state.confirmed.version }
    fun buildCounts(build: WikiPlanJob?, docs: Pair<Int, Int>?): Pair<Int, Int>? = build?.progress?.let { it.docs.done to it.docs.total } ?: docs
    fun writingDoc(build: WikiPlanJob?, directory: WikiDocsDirectory?): String? {
        val current = build?.progress?.current ?: return null
        directory?.categories.orEmpty().forEach { category ->
            category.docs.orEmpty().firstOrNull { it.slug == current.slug }?.let { doc -> return "${doc.number ?: ""} ${current.title.ifEmpty { doc.title }}" }
        }
        return current.title.ifEmpty { current.slug }
    }
    enum class JobLook { QUEUED, DRAFTING, HELD, FAILED, WRITING }
    data class JobCard(val look: JobLook, val title: String, val text: String, val link: Link?, val progress: Progress?) {
        enum class LinkTo { RUN, SETTINGS, RUNNERS }
        data class Link(val label: String, val to: LinkTo, val sessionId: String?)
        data class Progress(val done: Int, val total: Int, val now: String?)
    }
    fun failedText(job: WikiPlanJob, state: WikiPlanState, l10n: OrbitL10n = wikiEnL10n): String {
        val why = job.error ?: l10n.t(Wiki.planEndedNoDraft)
        state.draft?.let { return l10n.t(Wiki.planFailedDraftUnchanged, mapOf("why" to why, "version" to it.version.toString())) }
        return state.confirmed?.let { l10n.t(Wiki.planFailedConfirmedStays, mapOf("why" to why, "version" to it.version.toString())) }
            ?: l10n.t(Wiki.planFailedNothingSaved, mapOf("why" to why))
    }
    private fun runLink(sessionId: String?, l10n: OrbitL10n) = sessionId?.let { JobCard.Link(WikiPlanCopy.viewRun(l10n), JobCard.LinkTo.RUN, it) }
    fun jobCard(job: WikiPlanJob?, now: Instant, runnerOnline: Boolean?, failed: Pair<WikiPlanJob, WikiPlanState>?, inForce: Boolean,
        directory: WikiDocsDirectory?, l10n: OrbitL10n = wikiEnL10n): JobCard? {
        val draft = job?.takeIf { it.kind != "build" && it.state in openStates }
        val build = if (inForce) job?.takeIf { it.kind == "build" && it.state in openStates } else null
        val going = draft ?: build
        if (going != null) held(going, runnerOnline)?.let { why ->
            val link = if (why == Held.RUNNER_OFFLINE) JobCard.Link(WikiPlanCopy.viewRunners(l10n), JobCard.LinkTo.RUNNERS, null)
                else JobCard.Link(WikiPlanCopy.setUp(l10n), JobCard.LinkTo.SETTINGS, null)
            return JobCard(JobLook.HELD, WikiPlanCopy.held(l10n), heldText(going, why, l10n), link, null)
        }
        if (going != null && going.state == "queued") {
            return JobCard(JobLook.QUEUED, WikiPlanCopy.queued(l10n), WikiPlanCopy.queuedText(l10n), null, null)
        }
        if (draft != null && draft.state == "running") {
            val who = WikiPlanCopy.drafterServer(l10n)
            val text = draft.startedAt?.let {
                l10n.t(Wiki.planDraftingAttempt, mapOf(
                    "drafter" to who, "attempt" to (draft.attempt ?: 1).toString(),
                    "max" to (draft.attemptsMax ?: 3).toString(), "ago" to WikiHealthLogic.ago(it, now, l10n),
                ))
            } ?: l10n.t(Wiki.planDraftingWaiting, mapOf("drafter" to who))
            return JobCard(JobLook.DRAFTING, WikiPlanCopy.drafting(l10n), text, runLink(draft.sessionId, l10n), null)
        }
        if (build != null && build.state == "running") {
            val docs = directory?.takeIf { it.plan != null }?.docs?.let { it.written to it.total }
            val counts = buildCounts(build, docs)
            val written = counts?.let {
                l10n.t(Wiki.planWritingProgress, mapOf("done" to WikiArticleCopy.count(it.first, l10n), "total" to WikiArticleCopy.count(it.second, l10n)))
            } ?: WikiPlanCopy.writingSoon(l10n)
            val text = build.startedAt?.let {
                l10n.t(Wiki.planWritingProgressStarted, mapOf("written" to written, "ago" to WikiHealthLogic.ago(it, now, l10n)))
            } ?: written
            return JobCard(JobLook.WRITING, WikiPlanCopy.writing(l10n), text, runLink(build.sessionId, l10n),
                counts?.let { JobCard.Progress(it.first, it.second, writingDoc(build, directory)) })
        }
        if (failed != null) {
            val (left, state) = failed
            val title = if (state.confirmed != null || state.draft != null) WikiPlanCopy.redraftFailed(l10n) else WikiPlanCopy.jobFailed(l10n)
            return JobCard(JobLook.FAILED, title, failedText(left, state, l10n), runLink(left.sessionId, l10n), null)
        }
        if (inForce && job != null && job.kind == "build" && job.state == "failed")
            return JobCard(JobLook.FAILED, WikiPlanCopy.buildFailed(l10n), buildFailedText(job, l10n), runLink(job.sessionId, l10n), null)
        return null
    }
    fun buildFailedText(job: WikiPlanJob, l10n: OrbitL10n = wikiEnL10n) =
        if (job.error != null) l10n.t(Wiki.planBuildFailedWithError, mapOf("error" to job.error)) else l10n.t(Wiki.planBuildFailedText)

    val gateOrder = listOf("docCount", "protected", "references", "schema")
    fun gateTitle(check: String, l10n: OrbitL10n = wikiEnL10n) = when (check) {
        "docCount" -> l10n.t(Wiki.planGateDocCount); "protected" -> l10n.t(Wiki.planGateProtected)
        "references" -> l10n.t(Wiki.planGateReferences); else -> l10n.t(Wiki.planGateSchema)
    }
    data class GateRow(val check: String, val ok: Boolean, val title: String, val text: String)
    data class RefRow(val where: String, val kind: String, val ref: String, val why: String)
    data class Gate(val passed: Boolean, val title: String, val line: String, val aside: String?, val rows: List<GateRow>,
        val refKinds: List<String>, val refs: List<RefRow>)
    private fun firstMatch(pattern: String, text: String): List<String>? = Regex(pattern).find(text)?.groupValues
    private enum class RefKindKey(val labelKey: String, val countKey: String) {
        SYMBOL(Wiki.planRefSymbol, Wiki.planRefCountSymbol),
        CODE_PATH(Wiki.planRefCodePath, Wiki.planRefCountCodePath),
        DOC_SECTION(Wiki.planRefDocSection, Wiki.planRefCountDocSection),
        DOC_PATH(Wiki.planRefDocPath, Wiki.planRefCountDocPath),
        CONTRACT(Wiki.planRefContract, Wiki.planRefCountContract),
        PROJECT(Wiki.planRefProject, Wiki.planRefCountProject),
        TOPIC(Wiki.planRefTopic, Wiki.planRefCountTopic),
        ANCHOR_PATH(Wiki.planRefAnchorPath, Wiki.planRefCountAnchorPath),
        ENTRY_KIND(Wiki.planRefEntryKind, Wiki.planRefCountEntryKind),
        DOCUMENT(Wiki.planRefDocument, Wiki.planRefCountDocument),
        CATEGORY(Wiki.planRefCategory, Wiki.planRefCountCategory),
        REFERENCE(Wiki.planRefReference, Wiki.planRefCountReference),
    }
    private fun refKind(path: String): RefKindKey {
        val kinds = listOf(
            "\\.sources\\.code\\[\\d+\\]\\.symbols\\[\\d+\\]$" to RefKindKey.SYMBOL,
            "\\.sources\\.code\\[\\d+\\](\\.path)?$" to RefKindKey.CODE_PATH,
            "\\.sources\\.docs\\[\\d+\\]\\.section$" to RefKindKey.DOC_SECTION,
            "\\.sources\\.docs\\[\\d+\\](\\.path)?$" to RefKindKey.DOC_PATH,
            "\\.sources\\.contracts\\[\\d+\\]" to RefKindKey.CONTRACT,
            "\\.sessions\\.projects\\[\\d+\\]$" to RefKindKey.PROJECT,
            "\\.sessions\\.topics\\[\\d+\\]$" to RefKindKey.TOPIC,
            "\\.sessions\\.anchorPaths\\[\\d+\\]$" to RefKindKey.ANCHOR_PATH,
            "\\.sessions\\.entryKinds\\[\\d+\\]$" to RefKindKey.ENTRY_KIND,
            "\\.scopeOut\\[\\d+\\]" to RefKindKey.DOCUMENT,
            "\\.category$" to RefKindKey.CATEGORY,
        )
        kinds.forEach { (pattern, key) -> if (firstMatch(pattern, path) != null) return key }
        return RefKindKey.REFERENCE
    }
    fun errorWhere(shown: Shown, path: String): Pair<ShownDoc?, String> {
        val doc = firstMatch("(?:^|\\.)docs\\[(\\d+)\\]", path)?.get(1)?.toIntOrNull()?.takeIf { it < shown.docs.size } ?: return null to "—"
        val row = shown.docs[doc]
        firstMatch("\\.sections\\[(\\d+)\\]", path)?.get(1)?.toIntOrNull()?.let { return row to "${row.number} §${it + 1}" }
        return row to row.number
    }
    data class Lost(val number: Int, val title: String, val movedTo: String?)
    fun lostSections(shown: Shown, base: Shown?, slug: String): List<Lost> {
        val before = base?.docs?.firstOrNull { it.slug == slug } ?: return emptyList()
        val now = shown.docs.firstOrNull { it.slug == slug } ?: return emptyList()
        if (!before.protected) return emptyList()
        val kept = now.sections.map { it.title }.toSet()
        return before.sections.mapIndexedNotNull { i, section ->
            if (section.title in kept) null
            else Lost(i + 1, section.title, shown.docs.firstOrNull { it.slug != slug && it.sections.any { s -> s.title == section.title } }?.number)
        }
    }
    private fun sameDoc(a: ShownDoc, b: ShownDoc) = a.title == b.title && a.question == b.question && a.audience == b.audience && a.scopeIn == b.scopeIn &&
        a.scopeOut == b.scopeOut && a.length == b.length &&
        a.sections.map { "${it.title}|${it.kind}|${it.covers}|${it.length}" } == b.sections.map { "${it.title}|${it.kind}|${it.covers}|${it.length}" }
    private fun joinAnd(items: List<String>, l10n: OrbitL10n) =
        if (items.size <= 1) items.firstOrNull() ?: ""
        else l10n.t(Wiki.listJoinAnd, mapOf("head" to items.dropLast(1).joinToString(", "), "tail" to items.last()))
    fun protectedText(shown: Shown, base: Shown?, l10n: OrbitL10n = wikiEnL10n): String {
        val kept = base?.docs.orEmpty().filter { it.protected }
        if (kept.isEmpty()) return l10n.t(Wiki.planGateNoProtected)
        val changed = mutableListOf<String>(); val unchanged = mutableListOf<String>()
        kept.forEach { doc ->
            val now = shown.docs.firstOrNull { it.slug == doc.slug }
            val number = now?.number ?: doc.number
            val lost = lostSections(shown, base, doc.slug)
            when {
                now == null -> changed += l10n.t(Wiki.planGateProtectedLeftOut, mapOf("number" to number))
                lost.isNotEmpty() -> {
                    val secs = lost.joinToString(", ") { l ->
                        val moved = l.movedTo?.let { m -> l10n.t(Wiki.planGateProtectedMovedTo, mapOf("target" to m)) } ?: ""
                        "§${l.number} ${l.title}$moved"
                    }
                    changed += l10n.t(Wiki.planGateProtectedLost, mapOf("number" to number, "sections" to secs))
                }
                !sameDoc(doc, now) -> changed += l10n.t(Wiki.planGateProtectedChanged, mapOf("number" to number))
                else -> unchanged += number
            }
        }
        if (changed.isEmpty()) return l10n.t(Wiki.planGateProtectedUnchanged, mapOf("list" to joinAnd(unchanged, l10n)))
        if (unchanged.isNotEmpty()) {
            return l10n.t(Wiki.planGateProtectedRestUnchanged, mapOf(
                "count" to unchanged.size, "changed" to changed.joinToString("; "), "list" to joinAnd(unchanged, l10n),
            ))
        }
        return "${changed.joinToString("; ")}."
    }
    fun toLook(shown: Shown): Int {
        val docs = shown.gate?.docs ?: shown.docs.size
        val target = shown.gate?.target ?: shown.target
        val outside = docs < target.min || docs > target.max
        return shown.repoCheck?.missing.orEmpty().size + shown.gate?.notes.orEmpty().size + (if (outside) 1 else 0)
    }
    fun gate(shown: Shown, base: Shown?, job: WikiPlanJob?, l10n: OrbitL10n = wikiEnL10n): Gate {
        val sha = shown.repoCheck?.let { WikiLogic.shortSha(it.sha) }
        val at = sha?.let { l10n.t(Wiki.planGateRefsCheckedAt, mapOf("sha" to it)) } ?: ""
        val gate = shown.gate
        val docs = gate?.docs ?: shown.docs.size
        val target = gate?.target ?: shown.target
        val skipped = gate?.checks?.get("protected") == "skipped"
        val newFields = gate?.needsNewFields.orEmpty()
        val notes = gate?.notes.orEmpty()
        val missing = shown.repoCheck?.missing.orEmpty()
        val outside = docs < target.min || docs > target.max
        val toLook = toLook(shown)
        val attempt = if (job?.version == shown.version) job.attempt?.let { l10n.t(Wiki.planGateAttempt, mapOf("attempt" to it.toString())) } else null
        fun rowOf(check: String): GateRow {
            val title = gateTitle(check, l10n)
            return when (check) {
                "docCount" -> {
                    val docsStr = counted(Wiki.documentCount, docs, l10n)
                    if (outside) GateRow(check, false, title,
                        l10n.t(Wiki.planGateDocsOutside, mapOf("docs" to docsStr, "min" to target.min.toString(), "max" to target.max.toString())))
                    else GateRow(check, true, title,
                        l10n.t(Wiki.planGateDocsWithin, mapOf("docs" to docsStr, "min" to target.min.toString(), "max" to target.max.toString())))
                }
                "protected" -> GateRow(check, true, title, if (skipped) l10n.t(Wiki.planGateProtectedSkipped) else protectedText(shown, base, l10n))
                "references" -> {
                    val checked = shown.repoCheck?.checked ?: 0
                    if (missing.isNotEmpty()) GateRow(check, false, title, l10n.t(Wiki.planGateRefsMissing, mapOf(
                        "found" to WikiArticleCopy.count(maxOf(0, checked - missing.size), l10n),
                        "checked" to WikiArticleCopy.count(checked, l10n), "sha" to (sha ?: ""),
                    )))
                    else GateRow(check, true, title, if (shown.repoCheck != null)
                        l10n.t(Wiki.planGateRefsAllFound, mapOf("checked" to WikiArticleCopy.count(checked, l10n), "sha" to (sha ?: "")))
                    else l10n.t(Wiki.planGateRefsLocal))
                }
                else -> GateRow(check, true, title, if (newFields.isEmpty()) l10n.t(Wiki.planGateFieldsOk)
                    else l10n.t(Wiki.planGateFieldsToAdd, mapOf(
                        "count" to newFields.size, "formatted" to WikiArticleCopy.count(newFields.size, l10n),
                        "list" to newFields.joinToString(", ") { "${it.name} (${it.at})" },
                    )))
            }
        }
        val kinds = LinkedHashMap<RefKindKey, Int>()
        val refs = missing.map { miss ->
            val path = miss.at ?: ""
            val key = refKind(path)
            kinds[key] = (kinds[key] ?: 0) + 1
            RefRow(errorWhere(shown, path).second, l10n.t(key.labelKey), miss.ref, WikiPlanCopy.missWhy(miss.kind, l10n))
        }
        return Gate(toLook == 0, if (toLook == 0) WikiPlanCopy.passed(l10n) else WikiPlanCopy.ready(l10n),
            if (toLook == 0) "${l10n.t(Wiki.planGateChecks, mapOf("count" to "4"))}$at"
            else "${l10n.t(Wiki.planGateToLookAt, mapOf("count" to WikiArticleCopy.count(toLook, l10n)))}$at", attempt,
            gateOrder.flatMap { check -> listOf(rowOf(check)) + notes.filter { it.check == check }.map { GateRow(check, false, gateTitle(check, l10n), it.text) } },
            kinds.entries.sortedByDescending { it.value }.map { (key, count) -> counted(key.countKey, count, l10n) }, refs)
    }

    fun categoryLine(category: ShownCategory, l10n: OrbitL10n = wikiEnL10n) = counted(Wiki.documentCount, category.docs.size, l10n)
    fun docLine(doc: ShownDoc, l10n: OrbitL10n = wikiEnL10n) =
        "${counted(Wiki.sectionCount, doc.sections.size, l10n)} · ${WikiPlanCopy.chars(doc.length, l10n)}"
    fun docMissing(shown: Shown, doc: ShownDoc) = shown.repoCheck?.missing.orEmpty().filter { miss ->
        miss.at?.let { firstMatch("^(?:plan\\.)?docs\\[${doc.index}\\](?:\\.|$)", it) != null } ?: false }
    fun drawsOn(doc: ShownDoc, l10n: OrbitL10n = wikiEnL10n): String {
        val docs = mutableListOf<String>(); val code = mutableListOf<String>(); val contracts = mutableListOf<String>()
        val topics = mutableListOf<String>(); val projects = mutableListOf<String>()
        fun add(value: String, list: MutableList<String>) { if (value !in list) list += value }
        var sessions = false
        doc.sections.forEach { section ->
            section.sources.docs.forEach { add(it.path, docs) }
            section.sources.code.forEach { add(it.path, code) }
            section.sources.contracts.forEach { add(it, contracts) }
            section.sources.sessions?.let { condition ->
                sessions = true
                condition.topics.forEach { add(it, topics) }
                condition.projects.forEach { add(it.id ?: it.title, projects) }
            }
        }
        val parts = mutableListOf<String>()
        if (docs.isNotEmpty()) parts += counted(Wiki.planDesignDocCount, docs.size, l10n)
        if (code.isNotEmpty()) parts += counted(Wiki.planCodePathCount, code.size, l10n)
        if (contracts.isNotEmpty()) parts += counted(Wiki.planContractCount, contracts.size, l10n)
        if (topics.isNotEmpty()) parts += l10n.t(Wiki.planTopicsList, mapOf("topics" to topics.joinToString(", ")))
        else if (sessions) parts += l10n.t(Wiki.planSessionsWord)
        if (projects.isNotEmpty()) parts += counted(Wiki.planProjectCount, projects.size, l10n)
        return if (parts.isEmpty()) l10n.t(Wiki.planNothingYet) else parts.joinToString(" · ")
    }
    fun sourcesSummary(section: ShownSection, l10n: OrbitL10n = wikiEnL10n): String {
        val parts = mutableListOf<String>()
        if (section.sources.docs.isNotEmpty()) parts += counted(Wiki.planDocSectionCount, section.sources.docs.size, l10n)
        if (section.sources.code.isNotEmpty()) parts += counted(Wiki.planCodeFileCount, section.sources.code.size, l10n)
        if (section.sources.contracts.isNotEmpty()) parts += counted(Wiki.planContractCount, section.sources.contracts.size, l10n)
        if (section.sources.sessions != null) parts += l10n.t(Wiki.planSessionsWord)
        if (parts.isNotEmpty()) return parts.joinToString(" · ")
        return if (section.kind == "overview") l10n.t(Wiki.planOverviewSumsUp) else l10n.t(Wiki.planNoSourcesYet)
    }
    fun sectionLine(section: ShownSection, l10n: OrbitL10n = wikiEnL10n) =
        listOf(WikiDocCopy.sectionKind(section.kind, l10n), WikiPlanCopy.sectionChars(section.length, l10n), sourcesSummary(section, l10n)).joinToString(" · ")
    fun sectionMeta(shown: Shown, section: ShownSection, l10n: OrbitL10n = wikiEnL10n): String {
        val parts = mutableListOf(WikiDocCopy.sectionKind(section.kind, l10n), WikiPlanCopy.sectionChars(section.length, l10n))
        if (section.sources.sessions != null && section.sources.docs.isEmpty() && section.sources.code.isEmpty() && section.sources.contracts.isEmpty())
            parts += l10n.t(Wiki.planSessionsWord)
        else shown.repoCheck?.let { parts += l10n.t(Wiki.planRefsCheckedAt, mapOf("sha" to WikiLogic.shortSha(it.sha))) }
        return parts.joinToString(" · ")
    }
    fun sourceFound(shown: Shown, doc: ShownDoc, section: Int, kind: String, at: Int): Boolean? {
        val tail = "docs[${doc.index}].sections[$section].sources.$kind[$at]"
        val plain = "docs[${doc.index}].sections[$section].$kind[$at]"
        val missed = shown.repoCheck?.missing.orEmpty().any { miss -> miss.at?.let { it.contains(tail) || it.contains(plain) } ?: false }
        if (missed) return false
        return if (shown.repoCheck != null) true else null
    }

    enum class ChangeOp {
        ADD_SECTION, REMOVE_SECTION, ADD_DOCUMENT, CHANGE_DOCUMENT;
        fun label(l10n: OrbitL10n = wikiEnL10n): String = when (this) {
            ADD_SECTION -> l10n.t(Wiki.planOpAddSection)
            REMOVE_SECTION -> l10n.t(Wiki.planOpRemoveSection)
            ADD_DOCUMENT -> l10n.t(Wiki.planOpAddDocument)
            CHANGE_DOCUMENT -> l10n.t(Wiki.planOpChangeDocument)
        }
        val label: String get() = label(wikiEnL10n)
    }
    data class ChangeRow(val mark: Mark, val n: String, val title: String, val note: String) { enum class Mark { SAME, ADD, REMOVE } }
    data class Change(val op: ChangeOp, val target: String, val title: String, val rows: List<ChangeRow>, val renumber: String?, val added: List<WikiPlanSectionInput>)
    private fun sectionMatch(aKey: String?, aTitle: String, bKey: String?, bTitle: String) = if (aKey != null && bKey != null) aKey == bKey else aTitle == bTitle
    private fun fmtRenumber(from: Int, end: Int, delta: Int, l10n: OrbitL10n): String? {
        if (from > end) return null
        if (from == end) return l10n.t(Wiki.planRenumberSingle, mapOf("from" to from.toString(), "to" to (from + delta).toString()))
        return l10n.t(Wiki.planRenumberRange, mapOf(
            "fromStart" to from.toString(), "fromEnd" to end.toString(),
            "toStart" to (from + delta).toString(), "toEnd" to (end + delta).toString(),
        ))
    }
    fun change(proposal: WikiPlanProposal, base: Shown?, l10n: OrbitL10n = wikiEnL10n): Change {
        val doc = proposal.change?.doc
        val slug = doc?.slug ?: ""
        val title = doc?.title ?: slug
        val sections = doc?.sections.orEmpty()
        fun note(section: WikiPlanSectionInput) = "${WikiDocCopy.sectionKind(section.kind, l10n)} · ${WikiPlanCopy.sectionChars(section.length, l10n)}"
        val before = base?.docs?.firstOrNull { it.slug == slug }
            ?: return Change(ChangeOp.ADD_DOCUMENT, title, l10n.t(Wiki.planChangeAddDoc, mapOf("title" to title)),
                sections.mapIndexed { i, s -> ChangeRow(ChangeRow.Mark.ADD, "+${i + 1}", s.title, note(s)) }, null, sections)
        val target = "${before.number} ${before.title}"
        val added = sections.withIndex().filter { item -> before.sections.none { sectionMatch(item.value.key, item.value.title, it.key, it.title) } }
        val removed = before.sections.withIndex().filter { item -> sections.none { sectionMatch(it.key, it.title, item.value.key, item.value.title) } }
        val count = before.sections.size
        if (added.isNotEmpty() && removed.isEmpty()) {
            val first = added.first()
            val rows = mutableListOf<ChangeRow>()
            if (first.index > 0) { val prev = sections[first.index - 1]; rows += ChangeRow(ChangeRow.Mark.SAME, "${first.index}", prev.title, WikiDocCopy.sectionKind(prev.kind, l10n)) }
            rows += added.map { ChangeRow(ChangeRow.Mark.ADD, "+${it.index + 1}", it.value.title, note(it.value)) }
            val from = first.index + 1
            return Change(ChangeOp.ADD_SECTION, target,
                if (added.size == 1) l10n.t(Wiki.planChangeAddSection, mapOf("number" to from.toString(), "title" to first.value.title))
                else l10n.t(Wiki.planChangeAddSections, mapOf("count" to added.size.toString())),
                rows, fmtRenumber(from, count, added.size, l10n), added.map { it.value })
        }
        if (removed.isNotEmpty() && added.isEmpty()) {
            val first = removed.first()
            val rows = removed.map { ChangeRow(ChangeRow.Mark.REMOVE, "−${it.index + 1}", it.value.title, WikiDocCopy.sectionKind(it.value.kind, l10n)) }
            val from = first.index + 2
            return Change(ChangeOp.REMOVE_SECTION, target,
                if (removed.size == 1) l10n.t(Wiki.planChangeRemoveSection, mapOf("number" to (first.index + 1).toString(), "title" to first.value.title))
                else l10n.t(Wiki.planChangeRemoveSections, mapOf("count" to removed.size.toString())),
                rows, fmtRenumber(from, count, -removed.size, l10n), emptyList())
        }
        return Change(ChangeOp.CHANGE_DOCUMENT, target, l10n.t(Wiki.planChangeDoc, mapOf("title" to before.title)),
            added.map { ChangeRow(ChangeRow.Mark.ADD, "+${it.index + 1}", it.value.title, note(it.value)) } +
                removed.map { ChangeRow(ChangeRow.Mark.REMOVE, "−${it.index + 1}", it.value.title, WikiDocCopy.sectionKind(it.value.kind, l10n)) },
            null, added.map { it.value })
    }
    fun sourceLines(sources: WikiPlanSourcesInput?, l10n: OrbitL10n = wikiEnL10n, projectTitle: (String) -> String? = { null }): List<String> {
        sources ?: return emptyList()
        val lines = mutableListOf<String>()
        sources.docs.orEmpty().forEach { lines += l10n.t(Wiki.planSourceLineDoc, mapOf("path" to "${it.path}${it.section?.let { s -> " § $s" } ?: ""}")) }
        sources.code.orEmpty().forEach {
            val symbols = it.symbols.orEmpty()
            lines += l10n.t(Wiki.planSourceLineCode, mapOf("path" to "${it.path}${if (symbols.isEmpty()) "" else " · ${symbols.joinToString(" · ")}"}"))
        }
        sources.contracts.orEmpty().forEach { lines += l10n.t(Wiki.planSourceLineContract, mapOf("path" to it.path)) }
        sources.sessions?.let { sessions ->
            val projects = sessions.projects.orEmpty().map { "「${projectTitle(it) ?: it}」" }
            val words = sessions.keywords.orEmpty()
            val inClause = if (projects.isEmpty()) "" else l10n.t(Wiki.planSourceLineSessionsIn, mapOf("projects" to projects.joinToString(", ")))
            val sinceClause = sessions.since?.let { l10n.t(Wiki.planSourceLineSessionsSince, mapOf("since" to it)) } ?: ""
            lines += "${l10n.t(Wiki.planSourceLineSessions)}$inClause$sinceClause${if (words.isEmpty()) "" else " · ${words.joinToString(" · ")}"}"
        }
        return lines
    }
    fun acceptNote(state: WikiPlanState, op: ChangeOp, l10n: OrbitL10n = wikiEnL10n): String {
        val next = nextVersion(state)
        state.draft?.let { return l10n.t(Wiki.planAcceptNoteDraft, mapOf("draft" to it.version.toString(), "next" to next.toString())) }
        return if (op == ChangeOp.ADD_DOCUMENT || op == ChangeOp.CHANGE_DOCUMENT)
            l10n.t(Wiki.planAcceptNoteConfirmDoc, mapOf("next" to next.toString()))
        else l10n.t(Wiki.planAcceptNoteConfirmSection, mapOf("next" to next.toString()))
    }
    fun acceptConfirms(state: WikiPlanState) = state.draft == null

    fun sectionInput(section: WikiPlanSection): WikiPlanSectionInput {
        val sources = section.sources
        val sessions = sources?.sessions?.let { c -> WikiPlanSessionConditionInput(c.projects.orEmpty().map { it.id }, c.since, c.until,
            c.keywords.orEmpty(), c.anchorPaths.orEmpty(), c.entryKinds.orEmpty(), c.topics.orEmpty(), c.evidence ?: "") }
        return WikiPlanSectionInput(section.key, section.title, section.kind, section.covers ?: "", section.length ?: 0,
            WikiPlanSourcesInput(sources?.docs.orEmpty().map { WikiPlanSources.DocSource(it.path, it.section) },
                sources?.code.orEmpty().map { WikiPlanSources.CodeSource(it.path, it.symbols.orEmpty()) },
                sources?.contracts.orEmpty().map { WikiPlanSources.ContractSource(it.path) }, sessions),
            section.extra?.takeIf { it.isNotEmpty() })
    }
    fun docInput(doc: WikiPlanDoc) = WikiPlanDocInput(doc.category, doc.slug, doc.title, doc.question ?: "", doc.audience.orEmpty(), doc.scopeIn.orEmpty(),
        doc.scopeOut.orEmpty().map { WikiPlanDoc.ScopeOut(it.text, it.docs.orEmpty()) }, doc.length ?: WikiPlanRange(0, 0), doc.protected ?: false,
        doc.sections.orEmpty().map(::sectionInput), doc.extra?.takeIf { it.isNotEmpty() })

    data class DocForm(val title: String, val question: String, val audience: List<String>, val scopeIn: List<String>, val length: WikiPlanRange,
        val protected: Boolean, val sections: List<Section>) {
        data class Section(val key: String?, val title: String, val kind: String, val id: String = key ?: UUID.randomUUID().toString())
    }
    fun docForm(doc: WikiPlanDoc) = DocForm(doc.title, doc.question ?: "", doc.audience.orEmpty(), doc.scopeIn.orEmpty(), doc.length ?: WikiPlanRange(0, 0),
        doc.protected ?: false, doc.sections.orEmpty().map { DocForm.Section(it.key, it.title, it.kind) })
    fun docEdit(doc: WikiPlanDoc, form: DocForm): WikiPlanDocInput {
        val input = docInput(doc)
        val byKey = LinkedHashMap<String, WikiPlanSectionInput>().apply { input.sections.forEach { s -> s.key?.let { putIfAbsent(it, s) } } }
        fun lines(items: List<String>) = items.map { it.trim() }.filter { it.isNotEmpty() }
        return input.copy(title = form.title.trim(), question = form.question.trim(), audience = lines(form.audience), scopeIn = lines(form.scopeIn),
            length = form.length, protected = form.protected, sections = form.sections.map { row ->
                val title = row.title.trim()
                val kept = row.key?.let { byKey[it] }
                kept?.copy(title = title, kind = row.kind) ?: WikiPlanSectionInput(title = title, kind = row.kind, covers = title, length = WikiPlanCopy.newSectionLength)
            })
    }
    fun docEditBody(version: Int, slug: String, doc: WikiPlanDocInput) = buildJsonObject { put("baseVersion", version); put("docSlug", slug); put("doc", doc.json()) }
    fun sectionEditBody(version: Int, slug: String, section: WikiPlanSection, title: String, kind: String, covers: String, length: Int): JsonObject {
        val input = sectionInput(section).copy(title = title.trim(), kind = kind, covers = covers.trim(), length = length)
        return buildJsonObject { put("baseVersion", version); put("docSlug", slug); put("sectionKey", section.key); put("section", input.json()) }
    }

    enum class Look { HELD, DRAFT_FAILED, DRAFT_READY, CHANGES, DRAFTING, QUEUED, WRITING, NO_PLAN }
    fun look(state: WikiPlanState, runnerOnline: Boolean?): Look? {
        val open = openJob(state); val build = buildJob(state)
        return when {
            held(open ?: build, runnerOnline) != null -> Look.HELD
            failedJob(state) != null -> Look.DRAFT_FAILED
            state.draft != null -> Look.DRAFT_READY
            state.proposals.orEmpty().isNotEmpty() -> Look.CHANGES
            open?.state == "running" -> Look.DRAFTING
            open?.state == "queued" -> Look.QUEUED
            build != null && state.confirmed != null -> Look.WRITING
            state.confirmed == null && open == null -> Look.NO_PLAN
            else -> null
        }
    }
    fun pending(state: WikiPlanState, runnerOnline: Boolean?) = (if (held(openJob(state) ?: buildJob(state), runnerOnline) != null) 1 else 0) +
        (if (failedJob(state) != null) 1 else 0) + (if (state.draft != null) 1 else 0) + state.proposals.orEmpty().size
    data class Banner(val text: String, val amber: Boolean, val toSettings: Boolean)

    data class WaitingBanner(val banner: Banner, val look: Look, val count: Int)

    fun waitingBanners(state: WikiPlanState, now: Instant, docs: Pair<Int, Int>?, runnerOnline: Boolean?, l10n: OrbitL10n = wikiEnL10n): List<WaitingBanner> =
        listOf(Look.HELD to (if (held(openJob(state) ?: buildJob(state), runnerOnline) != null) 1 else 0),
            Look.DRAFT_FAILED to (if (failedJob(state) != null) 1 else 0), Look.DRAFT_READY to (if (state.draft != null) 1 else 0),
            Look.CHANGES to state.proposals.orEmpty().size)
            .filter { (_, count) -> count > 0 }
            .map { (look, count) -> WaitingBanner(banner(look, state, now, docs, runnerOnline, l10n), look, count) }
    fun banner(look: Look, state: WikiPlanState, now: Instant, docs: Pair<Int, Int>?, runnerOnline: Boolean?, l10n: OrbitL10n = wikiEnL10n): Banner {
        val job = openJob(state)
        return when (look) {
            Look.HELD -> {
                val why = held(job ?: buildJob(state), runnerOnline)
                if (job != null) {
                    if (why == Held.RUNNER_OFFLINE) Banner(l10n.t(Wiki.planBannerHeldDraftOffline), true, false)
                    else Banner(l10n.t(Wiki.planBannerHeldDraftSetup), true, true)
                } else {
                    if (why == Held.RUNNER_OFFLINE) Banner(l10n.t(Wiki.planBannerHeldWriteOffline), true, false)
                    else Banner(l10n.t(Wiki.planBannerHeldWriteSetup), true, true)
                }
            }
            Look.DRAFT_FAILED -> Banner(l10n.t(Wiki.planBannerDraftFailed), true, false)
            Look.DRAFT_READY -> Banner(l10n.t(Wiki.planBannerDraftReady), true, false)
            Look.CHANGES -> Banner(counted(Wiki.planBannerChanges, state.proposals.orEmpty().size, l10n), true, false)
            Look.DRAFTING -> Banner(job?.startedAt?.let { l10n.t(Wiki.planBannerDraftingStarted, mapOf("ago" to WikiHealthLogic.ago(it, now, l10n))) }
                ?: l10n.t(Wiki.planBannerDrafting), false, false)
            Look.QUEUED -> Banner(l10n.t(Wiki.planBannerQueued), false, false)
            Look.WRITING -> {
                val counts = buildCounts(buildJob(state), docs) ?: (0 to 0)
                Banner(l10n.t(Wiki.planBannerWriting, mapOf("done" to WikiArticleCopy.count(counts.first, l10n), "total" to WikiArticleCopy.count(counts.second, l10n))), false, false)
            }
            Look.NO_PLAN -> Banner(l10n.t(Wiki.planBannerNoPlan), false, false)
        }
    }
    fun draftFailedText(job: WikiPlanJob, state: WikiPlanState, l10n: OrbitL10n = wikiEnL10n) =
        "${if (state.confirmed != null || state.draft != null) WikiPlanCopy.redraftFailed(l10n) else WikiPlanCopy.jobFailed(l10n)}. ${failedText(job, state, l10n)}"
    fun draftReadyText(draft: WikiPlanVersion, l10n: OrbitL10n = wikiEnL10n): String {
        val look = toLook(fromVersion(draft))
        return if (look == 0) l10n.t(Wiki.planCardDraftPassed, mapOf("version" to draft.version.toString()))
        else l10n.t(Wiki.planCardDraftToLook, mapOf("version" to draft.version.toString(), "toLook" to WikiArticleCopy.count(look, l10n)))
    }
    fun draftReadyNote(draft: WikiPlanVersion, l10n: OrbitL10n = wikiEnL10n) =
        "${counted(Wiki.categoryCount, draft.categories.orEmpty().size, l10n)} · ${counted(Wiki.documentCount, draft.docs.orEmpty().size, l10n)}"
}
