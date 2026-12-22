package io.orbitd.android.text

import androidx.compose.runtime.*
import io.orbitd.android.core.auth.AuthSession
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.cards.SpanWords
import io.orbitd.android.core.cards.flag
import io.orbitd.android.core.cards.number
import io.orbitd.android.core.cards.obj
import io.orbitd.android.core.cards.text
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.formatNumber
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.translation.Translation
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.tasks.PillKind
import io.orbitd.android.tasks.TaskListLogic
import io.orbitd.android.tasks.TaskTime
import io.orbitd.android.watch.WatchSessionGlyph
import kotlinx.coroutines.CancellationException
import kotlinx.serialization.json.*
import org.commonmark.node.Node
import org.commonmark.node.Paragraph

/**
 * A task an agent's reply names on a line of its own — `[name](orbit-task:<id>)` — as its card (docs/mocks/task-link-card/board.png,
 * B): the web's `OrbitLinkCard`/`OrbitLinkGroup` (8c4f85f572) and OrbitKit's `OrbitLinkPlacement.loneTaskReference`. [id] is the
 * canonical UUID the server is asked with; [reference] the destination as written, which a tap opens.
 */
data class TaskLinkRef(val id: String, val reference: String) {
    /** What the link names, from its scheme: `task`, or `project` for an `orbit-project:` link (the project card, iOS's). */
    val kind: String get() = reference.removePrefix("orbit-").substringBefore(':')
    /** How the card store keeps the read it asks for: the kind and the id, since a read is asked for by both. */
    internal val key: String get() = "$kind:$id"
}

/** Where the task cards go: the same rule as web `loneReference` and OrbitKit `OrbitLinkPlacement` — a paragraph that is nothing but
 * one reference. A reference in a sentence, a list item or a table cell stays the link it is. */
object TaskLinkPlacement {
    private val loneReference = Regex("^\\[([^\\]]*)\\]\\((orbit-(?:task|session|project|list|wiki):[^)\\s]+)\\)$")

    /** The task a block names when it is nothing but a reference to one; null for anything else, and for another kind. A task in
     *  [shown] (canonical ids) is null too: a "Create task" row above already draws its card (docs/mocks/task-create-card, A), so
     *  the reply's own link to it stays a link. */
    fun loneTask(text: String, shown: Set<String> = emptySet()): TaskLinkRef? {
        val destination = loneReference.matchEntire(text.trim())?.groupValues?.get(2) ?: return null
        if (!destination.startsWith("orbit-task:")) return null
        val id = ObjectId.canonical(destination.substringAfter(':')) ?: return null
        if (id in shown) return null
        return TaskLinkRef(id, destination)
    }

    /** The project a block names when it is nothing but a reference to one, drawn as the project card (OrbitKit `projectCard`);
     *  null for anything else, and for a project in [shown], whose card is already under its "Create project" row. */
    fun loneProject(text: String, shown: Set<String> = emptySet()): TaskLinkRef? {
        val destination = loneReference.matchEntire(text.trim())?.groupValues?.get(2) ?: return null
        if (!destination.startsWith("orbit-project:")) return null
        val id = ObjectId.canonical(destination.substringAfter(':')) ?: return null
        if (id in shown) return null
        return TaskLinkRef(id, destination)
    }

    /** The card a block is: a task's, else a project's. */
    fun loneCard(text: String, shown: Set<String> = emptySet()): TaskLinkRef? = loneTask(text, shown) ?: loneProject(text, shown)

    /** The tasks and projects an Orbit create wrote, from its receipt's links (`ToolReceiptLinks`): drawn under its "Create task" or
     *  "Create project" row (docs/mocks/task-create-card, A). A link to another kind has no card here. */
    fun created(links: List<String>): List<TaskLinkRef> = links.mapNotNull { link ->
        if (!link.startsWith("orbit-task:") && !link.startsWith("orbit-project:")) return@mapNotNull null
        ObjectId.canonical(link.substringAfter(':'))?.let { TaskLinkRef(it, link) }
    }

    /** One thing a run of items is drawn as: an item as it was, a task card alone, or two or more task cards in a row as one list. */
    sealed interface Run<out T> {
        data class Item<T>(val item: T) : Run<T>
        data class Card<T>(val item: T, val ref: TaskLinkRef) : Run<T>
        data class Group(val refs: List<TaskLinkRef>) : Run<Nothing>
    }

    /** Two or more task cards in a row become one list; a task card alone stays a card; every other item stays as it was. */
    fun <T> runs(items: List<T>, task: (T) -> TaskLinkRef?): List<Run<T>> {
        val out = mutableListOf<Run<T>>()
        var run = mutableListOf<Pair<T, TaskLinkRef>>()
        fun flush() {
            if (run.size >= 2) out += Run.Group(run.map { it.second })
            else run.forEach { (item, ref) -> out += Run.Card(item, ref) }
            run = mutableListOf()
        }
        items.forEach { item ->
            val ref = task(item)
            when {
                ref == null -> { flush(); out += Run.Item(item) }
                // A project is a card of its own: only tasks in a row become one list.
                ref.kind != "task" -> { flush(); out += Run.Card(item, ref) }
                else -> run += item to ref
            }
        }
        flush()
        return out
    }

    /** "Show both languages", interleaved (web `InterleavedReply`): an item or a paragraph whose translation is nothing but a task
     * reference is a card — drawn with no bullet — and two or more in a row are one list, drawn once with no originals under it. */
    fun interleaved(pairs: List<Translation.BilingualPair>, shown: Set<String> = emptySet()): List<Run<Translation.BilingualPair>> =
        runs(pairs) { pair ->
            if (pair.kind == Translation.BlockKind.ITEM || pair.kind == Translation.BlockKind.PARAGRAPH) loneCard(pair.text, shown) else null
        }

    /** A message's blocks: each top-level paragraph that is nothing but a task reference is a card, read off the paragraph's own
     * source ([source] is what was parsed, with block source spans), so `[a](orbit-task:x "t")` or `<orbit-task:x>` stay links. */
    fun blocks(nodes: List<Node>, source: String, shown: Set<String> = emptySet()): List<Run<Node>> = runs(nodes) { node ->
        if (node !is Paragraph || node.sourceSpans.isEmpty()) return@runs null
        loneCard(node.sourceSpans.joinToString("\n") { span ->
            source.substring(span.inputIndex.coerceIn(0, source.length), (span.inputIndex + span.length).coerceIn(0, source.length))
        }, shown)
    }
}

/** What the server said of one task (`LinkPreviewTask` in src/shared/src/link-preview.ts). */
data class TaskLinkPreview(val title: String, val status: String, val running: Boolean, val queued: Boolean, val project: String?,
    val assignee: String?, val runs: Int, val lastRun: LastRun?, val updatedAt: String?,
    /** Whether a press of Run would start it now: the task list's own `runnable`. False from an older server, which does not say. */
    val runnable: Boolean = false) {
    data class LastRun(val runState: String, val numTurns: Int, val endedAt: String?, val error: String? = null)

    companion object {
        /** An `ok` preview with its task; null is "Not available" — unavailable, or an `ok` missing the task it promised. */
        fun of(preview: JsonObject): TaskLinkPreview? {
            if (preview.text("state") != "ok") return null
            val task = preview.obj("task") ?: return null
            val last = task.obj("lastRun")
            return TaskLinkPreview(task.text("title").orEmpty(), task.text("status").orEmpty(), task.flag("running"), task.flag("queued"),
                task.obj("project")?.text("title")?.takeIf { it.isNotEmpty() }, task.obj("assignee")?.text("name"),
                task.number("runs") ?: 0,
                last?.let { LastRun(it.text("runState").orEmpty(), it.number("numTurns") ?: 0, it.text("endedAt"), it.text("error")) },
                task.text("updatedAt"), (task["runnable"] as? JsonPrimitive)?.booleanOrNull == true)
        }
    }
}

/** What the server said of one project (`LinkPreviewProject` in src/shared/src/link-preview.ts): its lanes, which sum to [total],
 *  and its coordinator session's word and last activity, null when it has none to show. */
data class ProjectLinkPreview(val title: String, val total: Int, val done: Int, val running: Int, val ready: Int, val blocked: Int,
    val awaitingVerification: Int, val failed: Int, val coordinatorWord: String?, val coordinatorAt: String?,
    val coordinatorTone: TaskLinkCopy.Tone = TaskLinkCopy.Tone.IDLE,
    val coordinatorGlyph: TaskLinkCopy.Glyph = TaskLinkCopy.Glyph.EMPTY) {
    /** Every lane that is not an outcome: the Tasks page's Open (OrbitKit `projectCard`). */
    val open: Int get() = running + ready + blocked + awaitingVerification
    /** Ready work and nothing running: the project page's stalled banner. */
    val stalled: Boolean get() = ready > 0 && running == 0

    companion object {
        fun of(preview: JsonObject): ProjectLinkPreview? {
            if (preview.text("state") != "ok") return null
            val project = preview.obj("project") ?: return null
            val lanes = project.obj("buckets")
            fun lane(name: String) = lanes?.number(name) ?: 0
            val coordinator = project.obj("coordinator")
            val display = coordinator?.let { io.orbitd.android.directory.SessionDisplay.state(io.orbitd.android.directory.SessionDisplay.facts(it)) }
            val legacy = if (coordinator != null && display == null) WatchSessionGlyph.of(coordinator.text("runState").orEmpty()) else null
            val word = display?.word ?: legacy?.label
            val tone = when {
                display != null -> if (display == io.orbitd.android.directory.SessionDisplayState.RUNNING) TaskLinkCopy.Tone.LIVE else TaskLinkCopy.Tone.IDLE
                coordinator != null -> when (coordinator.text("runState").orEmpty()) {
                    "RUNNING" -> TaskLinkCopy.Tone.LIVE
                    "SUCCEEDED" -> TaskLinkCopy.Tone.DONE
                    "FAILED" -> TaskLinkCopy.Tone.FAILED
                    else -> TaskLinkCopy.Tone.IDLE
                }
                else -> TaskLinkCopy.Tone.IDLE
            }
            val glyph = when {
                display != null -> when (display.icon) {
                    io.orbitd.android.directory.SessionDisplayState.Icon.SPINNER -> TaskLinkCopy.Glyph.SPINNER
                    io.orbitd.android.directory.SessionDisplayState.Icon.CLOCK -> TaskLinkCopy.Glyph.CLOCK
                    else -> TaskLinkCopy.Glyph.EMPTY
                }
                coordinator != null -> when (coordinator.text("runState").orEmpty()) {
                    "RUNNING" -> TaskLinkCopy.Glyph.SPINNER
                    "SUCCEEDED" -> TaskLinkCopy.Glyph.CHECKED
                    "FAILED" -> TaskLinkCopy.Glyph.CROSSED
                    else -> TaskLinkCopy.Glyph.EMPTY
                }
                else -> TaskLinkCopy.Glyph.EMPTY
            }
            return ProjectLinkPreview(project.text("title").orEmpty(), project.number("total") ?: 0, lane("done"), lane("running"),
                lane("ready"), lane("blocked"), lane("awaitingVerification"), lane("failed"), word,
                coordinator?.let { it.text("lastTurnAt") ?: it.text("updatedAt") ?: it.text("createdAt") },
                tone, glyph)
        }
    }
}

/** Every word a task card says: the web's `orbitLinkRuns`, `orbitLinkTurns`, `orbitLinkLastRun`, `taskFacts`, `taskState`. */
object TaskLinkCopy {
    private val ENGLISH = OrbitL10n(UiLanguage.EN)
    const val SEPARATOR = " · "

    /** A press of Run would start it now: the server says it is runnable and nothing carries it yet — the Tasks list's row rule. */
    fun startable(task: TaskLinkPreview): Boolean = task.runnable && !task.running && !task.queued && task.status != "DONE"
    /** A task card's start press: the Tasks list's row action (web `RUN_ENTRY_LABEL`), Retry for a failed task. */
    fun runLabel(task: TaskLinkPreview, l10n: OrbitL10n = ENGLISH): String =
        if (task.status == "FAILED") l10n.t(Common.retry) else l10n.t(Sessions.orbitLinkRun)
    fun notAvailable(l10n: OrbitL10n) = l10n.t(Sessions.orbitLinkNotAvailable)
    fun unavailableReason(l10n: OrbitL10n) = l10n.t(Sessions.orbitLinkUnavailableReason)
    /** A project card's type name (OrbitKit `OrbitLinkCopy`). */
    fun project(l10n: OrbitL10n) = l10n.t(Common.project)

    fun runs(count: Int, l10n: OrbitL10n = ENGLISH) = if (count == 0) l10n.t(Sessions.orbitLinkNeverRun) else l10n.t(Sessions.orbitLinkRuns, mapOf("count" to count, "shown" to l10n.formatNumber(count)))
    fun activeRun(count: Int, l10n: OrbitL10n = ENGLISH) =
        if (count > 0) l10n.t(Sessions.orbitLinkActiveRun, mapOf("number" to l10n.formatNumber(count))) else l10n.t(Sessions.orbitLinkNeverRun)
    fun turns(count: Int, l10n: OrbitL10n = ENGLISH) = l10n.t(Sessions.orbitLinkTurns, mapOf("count" to count, "shown" to l10n.formatNumber(count)))
    fun lastRun(word: String, turns: Int, l10n: OrbitL10n = ENGLISH) =
        if (turns > 0) l10n.t(Sessions.orbitLinkLastRunTurns, mapOf("word" to word, "turns" to turns(turns, l10n)))
        else l10n.t(Sessions.orbitLinkLastRun, mapOf("word" to word))
    fun taskCount(count: Int, l10n: OrbitL10n = ENGLISH) = l10n.t(Sessions.orbitLinkTasks, mapOf("count" to count, "shown" to l10n.formatNumber(count)))

    /** "Done 7 / 8 · Open 1 · Running 1 · Failed 1": the Tasks page's progress line, Running and Failed left out at none
     * (OrbitKit `OrbitLinkCopy.progressLine`). */
    fun progressLine(p: ProjectLinkPreview, l10n: OrbitL10n = ENGLISH): String = listOfNotNull(
        "${l10n.t(Common.statusDone)} ${l10n.formatNumber(p.done)} / ${l10n.formatNumber(p.total)}", "${l10n.t(Sessions.orbitLinkOpen)} ${l10n.formatNumber(p.open)}",
        p.running.takeIf { it > 0 }?.let { "${l10n.t(Common.running)} ${l10n.formatNumber(it)}" },
        p.failed.takeIf { it > 0 }?.let { "${l10n.t(Common.statusFailed)} ${l10n.formatNumber(it)}" })
        .joinToString(SEPARATOR)

    /** Compact header facts for a unified Create project card (`Done 2 / 5 · Open 3 · 5m ago`, or `No tasks yet`). */
    fun projectHeaderFacts(p: ProjectLinkPreview, time: String?, l10n: OrbitL10n = ENGLISH): String =
        listOfNotNull(if (p.total > 0) progressLine(p, l10n) else l10n.t(Sessions.orbitLinkNoTasks), time).joinToString(SEPARATOR)

    /** The project page's stalled banner, word for word (OrbitKit `OrbitLinkCopy.stalled`). */
    fun stalled(ready: Int, l10n: OrbitL10n = ENGLISH) = l10n.t(Sessions.orbitLinkStalled, mapOf("count" to ready, "shown" to l10n.formatNumber(ready)))

    /** "Coordinator · Running": the coordinator session's word, under the card's rule. */
    fun coordinatorLine(word: String, l10n: OrbitL10n = ENGLISH) = "${l10n.t(Sessions.listCoordinator)}$SEPARATOR${stateWord(word, l10n)}"

    /** A session's state word in the reader's language; a word this build does not know keeps its own. */
    private fun stateWord(word: String, l10n: OrbitL10n): String =
        STATE_WORDS.firstOrNull { ENGLISH.t(it) == word }?.let { l10n.t(it) } ?: word
    private val STATE_WORDS = listOf(Common.running, Common.statusDone, Common.statusFailed, Common.statusCancelled,
        Sessions.displayQueued, Sessions.displayFinished, Sessions.lineSucceeded, Sessions.displayIdle)

    /** `orbit-ws01 · run 1 · 4 turns` / `orbit-ws01 · 1 run · 191 turns`: who has it and how its runs went, without
     * repeating the card's own live state word (`1 run · last Running` -> `run 1`, `last Finished` omitted on Done). */
    fun facts(task: TaskLinkPreview, l10n: OrbitL10n = ENGLISH): String {
        val lead = task.assignee ?: l10n.t(Sessions.orbitLinkUnassigned)
        if (task.running) {
            return listOfNotNull(lead, activeRun(task.runs, l10n), task.lastRun?.numTurns?.takeIf { it > 0 }?.let { turns(it, l10n) })
                .joinToString(SEPARATOR)
        }
        val parts = mutableListOf(lead, runs(task.runs, l10n))
        task.lastRun?.let { run ->
            val rawWord = run.error?.trim()?.takeIf { it.isNotEmpty() } ?: WatchSessionGlyph.of(run.runState).label
            val trimmed = rawWord.trim()
            val lower = trimmed.lowercase(java.util.Locale.US)
            when {
                task.status == "DONE" && lower in setOf("finished", "succeeded", "done", "idle") ->
                    if (run.numTurns > 0) parts += turns(run.numTurns, l10n)
                task.status == "FAILED" -> {
                    if (run.numTurns > 0) parts += turns(run.numTurns, l10n)
                    if (trimmed.isNotEmpty() && lower != "failed") parts += trimmed
                }
                else -> parts += lastRun(stateWord(rawWord, l10n), run.numTurns, l10n)
            }
        }
        return parts.joinToString(SEPARATOR)
    }

    data class BatchAggregate(val tone: Tone, val glyph: Glyph, val label: String, val doneSummary: String?)

    fun batchAggregate(tasks: List<TaskLinkPreview?>, total: Int, l10n: OrbitL10n = ENGLISH): BatchAggregate? {
        val loaded = tasks.filterNotNull()
        val running = loaded.count { it.running }
        val failed = loaded.count { !it.running && it.status == "FAILED" }
        val done = loaded.count { !it.running && it.status == "DONE" }
        val queued = loaded.count { !it.running && it.queued }
        val doneSummary = if (done > 0 && done < total) l10n.t(Sessions.orbitLinkCountDone, mapOf("count" to l10n.formatNumber(done))) else null
        return when {
            running > 0 -> BatchAggregate(Tone.LIVE, Glyph.SPINNER, l10n.t(Sessions.displayCountRunning, mapOf("count" to l10n.formatNumber(running))), doneSummary)
            failed > 0 -> BatchAggregate(Tone.FAILED, Glyph.CROSSED, l10n.t(Sessions.displayCountFailed, mapOf("count" to l10n.formatNumber(failed))), doneSummary)
            loaded.size == total && total > 0 && done == total -> BatchAggregate(Tone.DONE, Glyph.CHECKED, l10n.t(Sessions.subagentAllDone), null)
            queued > 0 -> BatchAggregate(Tone.IDLE, Glyph.CLOCK, l10n.t(Sessions.displayCountQueued, mapOf("count" to l10n.formatNumber(queued))), doneSummary)
            doneSummary != null -> BatchAggregate(Tone.IDLE, Glyph.EMPTY, "", doneSummary)
            else -> null
        }
    }

    /** A lone card's second line: the project, the facts and when anything last happened. */
    fun cardLine(task: TaskLinkPreview, time: String?, l10n: OrbitL10n = ENGLISH): String =
        listOfNotNull(task.project, facts(task, l10n), time).joinToString(SEPARATOR)

    /** A list row's line: the facts, after the row's own project only when the header shows none. */
    fun rowLine(task: TaskLinkPreview, sharedProject: String?, l10n: OrbitL10n = ENGLISH): String =
        listOfNotNull(if (sharedProject == null) task.project else null, facts(task, l10n)).joinToString(SEPARATOR)

    /** When anything last happened to the task, relative: the newest run's end, else the task's update. */
    fun time(task: TaskLinkPreview, now: java.time.Instant = java.time.Instant.now(), l10n: OrbitL10n = ENGLISH): String? =
        (task.lastRun?.endedAt ?: task.updatedAt)?.let { TaskTime.relative(it, now) }?.let { SpanWords.ago(it, l10n) }

    /** The project said once in a list's header: every row's task read, all in one non-empty project. */
    fun sharedProject(tasks: List<TaskLinkPreview?>): String? {
        if (tasks.isEmpty() || tasks.any { it == null }) return null
        return tasks.map { it!!.project }.distinct().singleOrNull()
    }

    enum class Tone { LIVE, DONE, FAILED, IDLE }
    enum class Glyph { SPINNER, CLOCK, CHECKED, CROSSED, MINUS, EMPTY }
    data class State(val word: String, val tone: Tone, val glyph: Glyph)

    /** The task list's own word for the task, its tone and its glyph. */
    fun state(task: TaskLinkPreview, l10n: OrbitL10n = ENGLISH): State {
        val word = l10n.t(when ((TaskListLogic.overlayPill(task.running, task.queued) ?: TaskListLogic.statusPill(task.status)).kind) {
            PillKind.RUNNING -> Common.running
            PillKind.QUEUED -> Sessions.displayQueued
            PillKind.DONE -> Common.statusDone
            PillKind.IN_PROGRESS -> Common.statusInProgress
            PillKind.FAILED -> Common.statusFailed
            PillKind.CANCELLED -> Common.statusCancelled
            PillKind.OPEN -> Common.statusOpen
        })
        return when {
            task.running -> State(word, Tone.LIVE, Glyph.SPINNER)
            task.queued -> State(word, Tone.IDLE, Glyph.CLOCK)
            task.status == "DONE" -> State(word, Tone.DONE, Glyph.CHECKED)
            task.status == "FAILED" -> State(word, Tone.FAILED, Glyph.CROSSED)
            task.status == "CANCELLED" -> State(word, Tone.IDLE, Glyph.MINUS)
            task.status == "IN_PROGRESS" -> State(word, Tone.LIVE, Glyph.EMPTY)
            else -> State(word, Tone.IDLE, Glyph.EMPTY)
        }
    }
}

/**
 * The task cards of one conversation view, read together (web `OrbitLinkCardsProvider`): a card registers the tasks it shows as it
 * is drawn, and the view reads every one it has not read yet in one request — up to [MAX_REFS] a request, which is what the endpoint
 * takes. [TaskLinkCardsReads] reads them all again when the conversation's own data is read again, and on no clock of its own.
 * Answers are kept by UUID, so both spellings of one id are one task. An id with no answer yet is loading; a [Unavailable] one is
 * "Not available".
 */
@Stable
class TaskLinkCards(private val fetch: suspend (List<String>) -> JsonArray,
    /** Start a task: the Tasks list's Run (`POST /tasks/:id/execute`), one name per press. Null where nothing can start one. */
    private val execute: (suspend (String) -> Unit)? = null) {
    sealed interface Answer
    data class Ready(val task: TaskLinkPreview) : Answer
    data class ReadyProject(val project: ProjectLinkPreview) : Answer
    data object Unavailable : Answer

    internal val wanted = mutableStateListOf<String>()
    private val known = mutableSetOf<String>()
    private val answers = mutableStateMapOf<String, Answer>()

    fun answer(id: String): Answer? = answers[id]

    /** Whether a card here can start a task at all. */
    val canRun: Boolean get() = execute != null
    /** The tasks a Run press is starting, so the button says so until the run is accepted. */
    val starting = mutableStateListOf<String>()

    /** A card's Run press: start the task, then read its card again so it turns Running rather than offering a second run. The
     * answer is null once the run is accepted, else why it was not. */
    suspend fun run(ref: TaskLinkRef, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? {
        val execute = execute ?: return null
        if (ref.id in starting) return null
        starting += ref.id
        try {
            execute(ref.id)
        } catch (cancel: CancellationException) {
            throw cancel
        } catch (error: Exception) {
            return l10n.t(Sessions.readerLinkRunFailed, mapOf("reason" to (error.message ?: l10n.t(Sessions.readerLinkRunRefused))))
        } finally {
            starting -= ref.id
        }
        read(listOf(ref.key))
        return null
    }

    fun register(refs: List<TaskLinkRef>) {
        val fresh = refs.map { it.key }.filter { known.add(it) }
        if (fresh.isNotEmpty()) wanted.addAll(fresh)
    }

    /** One request a batch of [MAX_REFS], each read named `<kind>:<id>` ([TaskLinkRef.key]). A failed read leaves what was shown as it
     * was. */
    suspend fun read(keys: List<String>) {
        keys.chunked(MAX_REFS).forEach { batch ->
            val previews = try { fetch(batch) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { return@forEach }
            previews.filterIsInstance<JsonObject>().forEachIndexed { index, preview ->
                // Keyed off the answer's own id; the server answers in the order it was asked, which is the fallback.
                val asked = batch.getOrNull(index)
                val id = preview.text("id")?.let(ObjectId::canonical) ?: asked?.substringAfter(':') ?: return@forEachIndexed
                val kind = preview.text("kind") ?: asked?.substringBefore(':')
                answers[id] = when (kind) {
                    "project" -> ProjectLinkPreview.of(preview)?.let(::ReadyProject)
                    else -> TaskLinkPreview.of(preview)?.let(::Ready)
                } ?: Unavailable
            }
        }
    }

    companion object {
        const val MAX_REFS = 50

        /** `POST /api/link-previews` with the signed-in owner's credentials. */
        fun of(auth: AuthSession, handle: SessionHandle) = TaskLinkCards(fetch = { keys ->
            val body = buildJsonObject {
                putJsonArray("refs") {
                    keys.forEach { key -> add(buildJsonObject { put("kind", key.substringBefore(':')); put("id", key.substringAfter(':')) }) }
                }
            }
            val answer = Wire.decode(auth.request(handle, ApiRequest(listOf("link-previews"), HttpMethod.POST,
                body = body.toString().encodeToByteArray())).body, JsonElement.serializer())
            (answer as? JsonObject)?.get("previews") as? JsonArray ?: JsonArray(emptyList())
        }, execute = { id ->
            // The Tasks list's own write: one trigger id per press, resent under the same name when an answer is lost.
            io.orbitd.android.tasks.TaskApi(auth, handle).execute(id, java.util.UUID.randomUUID().toString(), revision = "link-card:$id")
        })
    }
}

/** The conversation view's task cards; null outside one, where a task reference stays the link it is (the web draws cards only
 * inside a session view too). */
val LocalTaskLinkCards = staticCompositionLocalOf<TaskLinkCards?> { null }

/** The tasks this conversation's create rows draw as cards ([ids], canonical), and where a row adds what it read off a result it
 *  loaded whole ([note]): a reply's lone link to one of them stays a link rather than drawing the card twice. */
class CreatedTasks(val ids: Set<String>, val note: (List<String>) -> Unit)

val LocalCreatedTasks = compositionLocalOf<CreatedTasks?> { null }

/** Reads what the cards registered — what a frame registered in one request — and everything again whenever [refreshKey] moves. */
@Composable
fun TaskLinkCardsReads(cards: TaskLinkCards, refreshKey: Any?) {
    LaunchedEffect(cards, refreshKey) {
        val read = mutableSetOf<String>()
        snapshotFlow { cards.wanted.toList() }.collect { ids ->
            val fresh = ids.filter { read.add(it) }
            if (fresh.isNotEmpty()) cards.read(fresh)
        }
    }
}
