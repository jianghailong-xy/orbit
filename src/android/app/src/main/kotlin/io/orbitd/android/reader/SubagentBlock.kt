package io.orbitd.android.reader

import androidx.compose.runtime.compositionLocalOf
import io.orbitd.android.core.cards.NoLoginHere
import io.orbitd.android.core.cards.SpanWords
import io.orbitd.android.core.cards.SubagentFinished
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.wiki.RelativeTime
import io.orbitd.android.wiki.WikiRunsLogic
import java.time.Duration
import kotlinx.serialization.json.*

/**
 * One SubAgent run as the reader reads it (`GET /sessions/:id/subagents`), keyed by the `delegate` call it belongs to: what the
 * transcript's SubAgent block shows beside the call — tier, model, Why, time and cost (docs/subagent-design.md §6.4) — and what
 * the composer band's Agents row summarizes (`SubagentSessionSummary`). Mirrors `@orbit/shared`'s `SubagentRunView` and OrbitKit's
 * `SubagentRunView`.
 */
/** A RUNNING SubAgent run currently waiting in a runner's FIFO slot queue before starting. */
internal data class SubagentSlotWait(
    val runnerName: String? = null,
    val active: Int,
    val limit: Int,
    val position: Int? = null,
    val queuedTotal: Int,
    val since: String,
) {
    companion object {
        fun from(obj: JsonObject?): SubagentSlotWait? {
            if (obj == null) return null
            val active = (obj["active"] as? JsonPrimitive)?.intOrNull ?: return null
            val limit = (obj["limit"] as? JsonPrimitive)?.intOrNull ?: return null
            val queuedTotal = (obj["queuedTotal"] as? JsonPrimitive)?.intOrNull ?: 1
            val since = obj.string("since")?.ifEmpty { null } ?: return null
            return SubagentSlotWait(
                runnerName = obj.string("runnerName")?.ifEmpty { null },
                active = active,
                limit = limit,
                position = (obj["position"] as? JsonPrimitive)?.intOrNull,
                queuedTotal = queuedTotal,
                since = since,
            )
        }
    }
}

internal data class SubagentRun(val toolUseId: String, val type: String, val background: Boolean, val status: String,
    val level: String? = null, val model: String? = null, val modelLabel: String? = null, val reasons: List<String> = emptyList(),
    val costUsd: Double = 0.0, val resultSummary: String? = null, val createdAt: String, val endedAt: String? = null,
    /** The server's one-line Why: the tier, the pick with its provider once and why, any move, how many candidates were removed.
     * Null from a server before it kept one, and on rows from before then, whose Why is their reasons. */
    val why: String? = null,
    /** Every candidate the router removed, with its reason: the rest of what the Why line's Details open to. */
    val removed: List<Removed> = emptyList(),
    /** The workspace a remote SubAgent ran on; null on the parent's machine. */
    val workspaceName: String? = null,
    /** Paths the child's edit tools wrote: what an ended run left uncommitted in the working tree. */
    val changedFiles: List<String> = emptyList(),
    /** The Orbit workflow this run is a call of: its [WorkflowRun.id]. Such a run's `toolUseId` is `<the workflow call's tool_use
     * id>#<callIndex>`. Null, as are the three below, on a `delegate` call's run and from a server before it sent them. */
    val workflowRunId: String? = null,
    /** The call's place in the script, from 0 in the order the script made its `agent()` calls. */
    val callIndex: Int? = null,
    /** The `agent()` call's `label` and `phase`, as the script gave them. */
    val label: String? = null,
    val phase: String? = null,
    /** The run's own id, if the server sent one (`runId`). */
    val runId: String? = null,
    /** The `delegate` call's short 3-to-8-word description, shown on the Agents band and list. */
    val description: String? = null,
    /** The coding engine the run executed on (`claude`, `codex`, `dsh`, `kimi`, `antigravity`, `opencode`, `cursor`). */
    val engine: String? = null,
    /** Whether the SubAgent ran read-only (no edits in the working tree). */
    val readonly: Boolean = false,
    /** Reasoning effort chosen by the router, if any. */
    val effort: String? = null,
    /** When execution actually started (remote claim or local slot admission); null while queued or on older rows. */
    val startedAt: String? = null,
    /** Non-null while status == "RUNNING" and the run is waiting in a runner's FIFO slot queue. */
    val slotWait: SubagentSlotWait? = null,
    /** A cross-machine run in a GitHub workspace (docs/workspace-machines-design.md §7.2, §9.4): the machine it ran on, the checkpoint
     * it was synced from, and the commit it returned once a write-capable run's changes synced back. All null otherwise. */
    val targetMachineName: String? = null, val syncBaseSha: String? = null, val syncResultSha: String? = null,
    /** The machine a remote run went to, sent only when its workspace has several; null from older servers. */
    val machineName: String? = null) {
    /** Where it ran, as the Agents list names it: the machine when its workspace has several, else the workspace;
     * null on the session's own machine. */
    val place: String? get() = machineName?.ifEmpty { null } ?: workspaceName?.ifEmpty { null }
    /** The block's sync badges (web `chat-subagent-sync`): `<machine> · synced <sha>`, then `returned <sha>` once changes came back. */
    fun syncBadges(l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): List<String> = syncBaseSha?.let { base ->
        listOfNotNull(l10n.t(Sessions.subagentSynced, mapOf("machine" to (targetMachineName ?: l10n.t(Sessions.subagentRemovedMachine)), "sha" to base.take(7))),
            syncResultSha?.let { l10n.t(Sessions.subagentReturned, mapOf("sha" to it.take(7))) })
    }.orEmpty()
    /** A background call answers at once, so its card's own status cannot say whether the work still goes on. */
    val isRunning: Boolean get() = status == "RUNNING"
    /** Whether the run is alive and waiting for a free slot in a runner's FIFO pool. */
    val isQueued: Boolean get() = isRunning && slotWait != null

    data class Removed(val provider: String, val engine: String? = null, val model: String? = null, val effort: String? = null,
        val reason: String)

    companion object {
        fun from(row: JsonObject): SubagentRun? {
            val id = row.string("toolUseId")?.ifEmpty { null } ?: return null
            return SubagentRun(id, row.string("type").orEmpty(), (row["background"] as? JsonPrimitive)?.booleanOrNull == true,
                row.string("status").orEmpty(), row.string("level"), row.string("model"), row.string("modelLabel"),
                (row["reasons"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull },
                (row["costUsd"] as? JsonPrimitive)?.doubleOrNull ?: 0.0, row.string("resultSummary"), row.string("createdAt").orEmpty(),
                row.string("endedAt"), row.string("why"),
                (row["removed"] as? JsonArray).orEmpty().mapNotNull { it as? JsonObject }.mapNotNull { c ->
                    val provider = c.string("provider") ?: return@mapNotNull null
                    Removed(provider, c.string("engine"), c.string("model"), c.string("effort"), c.string("reason").orEmpty())
                },
                row.string("workspaceName"),
                (row["changedFiles"] as? JsonArray).orEmpty().mapNotNull { (it as? JsonPrimitive)?.contentOrNull?.ifEmpty { null } },
                row.string("workflowRunId"), (row["callIndex"] as? JsonPrimitive)?.intOrNull, row.string("label"), row.string("phase"),
                row.string("runId") ?: row.string("id"), row.string("description"), row.string("engine"),
                (row["readonly"] as? JsonPrimitive)?.booleanOrNull == true, row.string("effort"),
                row.string("startedAt"), SubagentSlotWait.from(row["slotWait"] as? JsonObject),
                targetMachineName = row.string("targetMachineName")?.ifEmpty { null }, syncBaseSha = row.string("syncBaseSha")?.ifEmpty { null },
                syncResultSha = row.string("syncResultSha")?.ifEmpty { null },
                machineName = row.string("machineName")?.ifEmpty { null })
        }

        /** The list by `delegate` call; the later row wins a repeated id, as on iOS. */
        fun byCall(rows: List<JsonObject>): Map<String, SubagentRun> = rows.mapNotNull(::from).associateBy { it.toolUseId }
    }
}

/**
 * Orbit's own SubAgent — a `mcp__orbit__delegate` call — as the transcript draws it (board docs/mocks/subagent/03.png, OrbitKit
 * `SubagentBlock`): the folded row's grey second line, the Background mark and the opened block's grey Why line. A phone has no room
 * for web's trailing meta, so the second line carries the type, tier and model and, once the run has ended, how long it took (never
 * what it cost). A background run puts `Background` in the type's place.
 */
internal data class SubagentBlock(val type: String, val background: Boolean, val detailLine: String, val why: String?, val running: Boolean,
    /** What the Why line's Details open to (web `subagentWhyDetails` and its list): every reason the router gave — none when the Why
     * line already is those reasons — then every removed candidate as `Removed · <provider>: <reason>`. */
    val details: List<String> = emptyList(),
    val slotWait: SubagentSlotWait? = null) {
    val queued: Boolean get() = running && slotWait != null

    companion object {
        const val TOOL_NAME = "mcp__orbit__delegate"
        private val en = OrbitL10n(UiLanguage.EN)

        /** [callRunning]: the call has no result yet — what says the block runs before the run itself has been read. */
        fun describe(input: JsonElement?, run: SubagentRun?, callRunning: Boolean, l10n: OrbitL10n = en): SubagentBlock {
            val args = input as? JsonObject
            val type = run?.type?.ifEmpty { null } ?: args?.string("type")?.ifEmpty { null } ?: "general"
            val background = run?.background ?: ((args?.get("background") as? JsonPrimitive)?.booleanOrNull == true)
            val parts = buildList {
                add(if (background) l10n.t(Sessions.transcriptToolBackground) else type)
                run?.level?.ifEmpty { null }?.let(::add)
                (run?.modelLabel?.ifEmpty { null } ?: run?.model?.ifEmpty { null })?.let(::add)
                duration(run)?.let { add(SpanWords.span(it, l10n)) }
            }
            val running = run?.isRunning ?: callRunning
            return SubagentBlock(type, background, parts.joinToString(" · "), why(run), running, details(run, l10n),
                slotWait = if (running) run?.slotWait else null)
        }

        /** `Waiting for a free slot on orbit-ws05`. */
        fun waitingForSlot(wait: SubagentSlotWait, l10n: OrbitL10n = en): String =
            wait.runnerName?.trim()?.takeIf { it.isNotEmpty() }?.let { l10n.t(Sessions.subagentWaitingForSlotOn, mapOf("runner" to it)) }
                ?: l10n.t(Sessions.subagentWaitingForSlot)

        fun queuedLine(wait: SubagentSlotWait, l10n: OrbitL10n = en): String {
            val slots = if (wait.limit > 0) " (${wait.active}/${wait.limit})" else ""
            val pos = wait.position?.let { " · ${l10n.t(Sessions.subagentQueuePosition, mapOf("position" to it))}" }.orEmpty()
            return "${waitingForSlot(wait, l10n)}$slots$pos"
        }

        fun queuedDetail(wait: SubagentSlotWait, l10n: OrbitL10n = en): String {
            val slots = if (wait.limit > 0) l10n.t(Sessions.subagentSlotsInUse, mapOf("active" to wait.active, "limit" to wait.limit))
                else l10n.t(Sessions.subagentAllSlotsInUse)
            val pos = wait.position?.let { " · ${l10n.t(Sessions.subagentFifoPosition, mapOf("position" to it))}" }.orEmpty()
            return l10n.t(Sessions.subagentStartsWhenFree, mapOf("slots" to "$slots$pos"))
        }

        fun waitingElapsed(since: String, now: java.time.Instant = java.time.Instant.now(), l10n: OrbitL10n = en): String {
            val start = RelativeTime.parse(since)
            val secs = if (start != null) maxOf(0.0, Duration.between(start, now).toMillis() / 1000.0) else 0.0
            return l10n.t(Sessions.subagentWaited, mapOf("duration" to SpanWords.span(WikiRunsLogic.duration(secs), l10n)))
        }

        /** The Why line (web `subagentWhy`): the server's one-line Why, or the router's reasons joined when it sent none. A run on
         * another workspace leads with how that workspace was chosen, its first reason. */
        private fun why(run: SubagentRun?): String? {
            if (run == null) return null
            val why = run.why?.ifEmpty { null } ?: run.reasons.filter { it.isNotEmpty() }.ifEmpty { null }?.joinToString(" · ") ?: return null
            val chosen = if (run.workspaceName.isNullOrEmpty()) null else run.reasons.firstOrNull()?.ifEmpty { null }
            return if (chosen != null && !why.startsWith(chosen)) "$chosen · $why" else why
        }

        private fun details(run: SubagentRun?, l10n: OrbitL10n): List<String> {
            if (run == null) return emptyList()
            val reasons = if (run.why.isNullOrEmpty()) emptyList() else run.reasons.filter { it.isNotEmpty() }
            return reasons + run.removed.map { c ->
                val engine = c.engine?.ifEmpty { null }?.takeIf { it != c.provider }?.let { " ($it)" }.orEmpty()
                val model = c.model?.ifEmpty { null }?.let { m -> ", $m" + c.effort?.ifEmpty { null }?.let { " · $it" }.orEmpty() }.orEmpty()
                l10n.t(Sessions.subagentRemovedLine, mapOf("line" to "${c.provider}$engine$model: ${NoLoginHere.routeReason(c.reason, l10n)}"))
            }
        }

        /** How long the run took, once it has ended: `41s`, `1m 12s` (web and iOS `wikiDuration`). */
        internal fun duration(run: SubagentRun?): String? {
            if (run == null || run.isRunning) return null
            val start = RelativeTime.parse(run.startedAt ?: run.createdAt) ?: return null
            val end = RelativeTime.parse(run.endedAt) ?: return null
            return WikiRunsLogic.duration(Duration.between(start, end).toMillis() / 1000.0)
        }

        /** Short human-readable engine name (OrbitKit `SubagentBlock.shortName`, web `agentShortName`). */
        internal fun shortName(engine: String): String = when (engine) {
            "claude" -> "Claude"
            "codex" -> "Codex"
            "kimi" -> "Kimi"
            "antigravity" -> "Antigravity"
            "opencode" -> "OpenCode"
            "dsh" -> "DeepSeek"
            "cursor" -> "Cursor"
            "grok" -> "Grok"
            "pi" -> "Pi"
            else -> engine.replaceFirstChar { it.uppercase() }
        }
    }
}

/**
 * What a SubAgent handed back (OrbitKit `SubagentResult`): a foreground call's result is `{ runId, status, result, … }`; a background
 * call's is only its receipt, so its result comes from the run once that has ended. Null while there is nothing to show.
 */
internal object SubagentResult {
    fun text(callResult: String?, run: SubagentRun?): String? {
        val text = callResult?.trim()?.ifEmpty { null } ?: return endedSummary(run)
        // The call's JSON clipped to a preview (the server trims a long result): the run's own text, never the receipt's opening brace.
        val obj = runCatching { Json.parseToJsonElement(text) as? JsonObject }.getOrNull()
            ?: return if (text.startsWith("{")) endedSummary(run) else text
        (obj["result"] as? JsonPrimitive)?.takeIf { it.isString }?.content?.ifEmpty { null }?.let { return it }
        endedSummary(run)?.let { return it }
        // A launch receipt (`{ runId, status: "running" }`): the work is drawn, not this.
        if (obj["runId"] != null) return null
        return text
    }

    private fun endedSummary(run: SubagentRun?): String? = run?.takeIf { !it.isRunning }?.resultSummary?.ifEmpty { null }
}

/**
 * What moves a session's SubAgent runs in the loaded window (OrbitKit `SubagentRuns.signature`, web `delegateRunsSignature`): each
 * top-level `delegate` call and its result, any `<orbit-subagent-finished>` wake turn, and any SubAgent `background_task` or REST
 * background row (matched by call id, `subagentRunId`, or `kind == "agent"`, so runs started above the loaded tail window still
 * trigger a refresh). Empty when the loaded window holds none of those.
 */
internal object SubagentRuns {
    /** [background]: the session's REST list (GET /sessions/:id/background), which says a background run ended when the window
     * no longer holds its `background_task` event. */
    fun signature(events: List<RunEvent>, background: List<JsonObject> = emptyList()): String {
        val calls = events.filter { it.type == "tool_use" && it.parent() == null &&
            (it.fields.string("name") ?: it.fields.string("toolName")) == SubagentBlock.TOOL_NAME }.mapNotNull { it.toolId() }.toSet()
        return buildList {
            calls.forEach { add(it) }
            events.forEach { event ->
                when (event.type) {
                    "tool_result" -> event.toolId()?.takeIf { it in calls }?.let { add("$it:result:${event.seq}") }
                    "background_task" -> {
                        val id = event.toolId()
                        val runId = event.fields.string("subagentRunId")?.ifEmpty { null }
                        if ((id != null && id in calls) || runId != null) {
                            add("${id ?: runId}:${event.fields.string("status")}")
                        }
                    }
                    "user" -> {
                        val wake = SubagentFinished.parse(event.fields.string("controlPlaneNote"))
                        wake?.runs?.forEach { run -> add("wake:${run.runId}:${run.status}") }
                    }
                }
            }
            background.forEach { row ->
                val id = row.string("toolUseId") ?: row.string("shellId")
                val isAgent = row.string("kind") == "agent"
                if (id != null && (id in calls || isAgent)) add("$id:${row.string("status")}")
            }
        }.joinToString(",")
    }
}

/**
 * Every Agent a session started, as the composer band's Agents row summarizes them and its opened list draws them (OrbitKit
 * `SubagentSessionSummary`, web `subagentSessionSummary`, docs/mocks/agents-band-models). No cost is shown.
 */
internal data class SubagentSessionSummary(
    val count: Int,
    val running: Int,
    val queued: Int = 0,
    val capsule: String,
    /** The runs, actively running first, then queued, then the rest newest first. */
    val rows: List<SubagentRun>,
    /** The models the runs took, most runs first. */
    val models: List<ModelCount>,
    /** Every place the runs ran, most runs first; the session's own machine is `name = null`. */
    val machines: List<MachineCount>,
    /** Whether any run went to another workspace. */
    val elsewhere: Boolean,
    /** Whether any run went to another workspace or another model than the session's. */
    val spread: Boolean,
    /** Whether the newest running run took the session's own engine and model (true while none runs). */
    val currentIsOwnModel: Boolean,
) {
    data class ModelCount(val label: String, val engine: String?, val count: Int)
    data class MachineCount(val name: String?, val count: Int)

    /** The newest running run, named while one runs; null while none does. */
    val current: SubagentRun? get() = rows.firstOrNull { it.isRunning }

    /** The band's words after "Agents". */
    val band: String get() = bandWords(OrbitL10n(UiLanguage.EN))

    /** [band] in one UI language. */
    fun bandWords(l10n: OrbitL10n): String {
        if (running <= 0 && queued <= 0) return "$count"
        val runningWords = l10n.t(Sessions.displayCountRunning, mapOf("count" to running))
        val queuedWords = l10n.t(Sessions.displayCountQueued, mapOf("count" to queued))
        if (running <= 0 && queued > 0) {
            val newest = described(current)
            if (newest.isEmpty()) return "$count · $queuedWords"
            return if (queued > 1) "$queuedWords · $newest" else "${l10n.t(Sessions.subagentWaitingForSlot)} · $newest"
        }
        if (queued > 0) return "$runningWords · $queuedWords"
        val newest = described(current)
        if (newest.isEmpty()) return "$count · $runningWords"
        return if (running > 1) "$runningWords · $newest" else newest
    }

    /** Accessibility description for the folded band row. */
    val spoken: String get() = spokenWords(OrbitL10n(UiLanguage.EN))

    /** [spoken] in one UI language. */
    fun spokenWords(l10n: OrbitL10n): String = buildList {
        add(l10n.t(Sessions.subagentSpoken, mapOf("band" to bandWords(l10n))))
        if (running > 0 || queued > 0) {
            current?.place?.let { add(l10n.t(Sessions.transcriptOnPlace, mapOf("place" to it))) }
        } else if (spread) {
            if (elsewhere) add(l10n.t(Sessions.subagentMachines, mapOf("count" to machines.size)))
            models.forEach { m -> add("${m.label} ${l10n.t(Sessions.subagentRuns, mapOf("count" to m.count))}") }
        }
    }.joinToString(l10n.t(Sessions.transcriptListSeparator))

    companion object {
        fun modelLabel(run: SubagentRun): String? =
            nonEmpty(run.modelLabel) ?: nonEmpty(run.model) ?: nonEmpty(run.engine)?.let(SubagentBlock::shortName)

        /** Model label for the expanded Agents list without a trailing 4+ digit build number. */
        fun sheetModelLabel(run: SubagentRun): String? {
            val label = modelLabel(run) ?: return null
            val words = label.split(" ").filter { it.isNotEmpty() }.toMutableList()
            if (words.size > 1 && words.last().length >= 4 && words.last().all { it.isDigit() }) {
                words.removeAt(words.lastIndex)
            }
            return words.joinToString(" ")
        }

        fun ownModel(run: SubagentRun, parentEngine: String?, parentModel: String?): Boolean {
            val engine = nonEmpty(run.engine) ?: return true
            return engine == parentEngine && nonEmpty(run.model) == nonEmpty(parentModel)
        }

        private fun described(run: SubagentRun?): String = run?.description?.trim().orEmpty()
        private fun nonEmpty(value: String?): String? = value?.takeIf { it.isNotEmpty() }

        fun make(runs: List<SubagentRun>, parentEngine: String? = null, parentModel: String? = null): SubagentSessionSummary? {
            if (runs.isEmpty()) return null
            val executing = runs.filter { it.isRunning && !it.isQueued }.sortedByDescending { it.createdAt }
            val waiting = runs.filter { it.isQueued }.sortedByDescending { it.createdAt }
            val runningCount = executing.size
            val queuedCount = waiting.size
            val rows = executing + waiting + runs.filter { !it.isRunning }.sortedByDescending { it.createdAt }
            val models = mutableListOf<ModelCount>()
            val machines = mutableListOf<MachineCount>()
            // Oldest first so a tie preserves the order runs were started in.
            for (run in rows.asReversed()) {
                val label = modelLabel(run)
                if (label != null) {
                    val engine = nonEmpty(run.engine) ?: parentEngine
                    val idx = models.indexOfFirst { it.label == label && it.engine == engine }
                    if (idx >= 0) models[idx] = models[idx].copy(count = models[idx].count + 1)
                    else models.add(ModelCount(label, engine, 1))
                }
                val place = run.place
                val mIdx = machines.indexOfFirst { it.name == place }
                if (mIdx >= 0) machines[mIdx] = machines[mIdx].copy(count = machines[mIdx].count + 1)
                else machines.add(MachineCount(place, 1))
            }
            val own: (SubagentRun) -> Boolean = { ownModel(it, parentEngine, parentModel) }
            val current = rows.firstOrNull { it.isRunning }
            return SubagentSessionSummary(
                count = runs.size,
                running = runningCount,
                queued = queuedCount,
                capsule = "${runs.size}",
                rows = rows,
                models = models.sortedByDescending { it.count },
                machines = machines.sortedByDescending { it.count },
                elsewhere = runs.any { nonEmpty(it.workspaceName) != null },
                spread = runs.any { nonEmpty(it.workspaceName) != null || !own(it) },
                currentIsOwnModel = current?.let(own) ?: true,
            )
        }
    }
}

/** The session's SubAgent runs by `delegate` call, as the reader last read them. */
internal val LocalSubagentRuns = compositionLocalOf<Map<String, SubagentRun>> { emptyMap() }

/** Callback to stop a queued or running SubAgent by run id. */
internal val LocalSubagentStopAction = compositionLocalOf<((String) -> Unit)?> { null }
