package io.orbitd.android.reader

import androidx.compose.runtime.Immutable
import io.orbitd.android.composer.OrbitModels
import io.orbitd.android.core.cards.BgJob
import io.orbitd.android.core.cards.ClaudeRegion
import io.orbitd.android.core.cards.OwnerChatReply
import io.orbitd.android.core.cards.ToolReceiptLinks
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.core.translation.Translation
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.text.TaskLinkPlacement
import kotlinx.serialization.json.*

internal fun JsonObject.string(key: String) = (get(key) as? JsonPrimitive)?.contentOrNull
internal fun RunEvent.toolId() = fields.string("toolUseId") ?: fields.string("tool_use_id") ?: fields.string("id")
internal fun RunEvent.parent() = fields.string("parentToolUseId")
internal fun RunEvent.body() = fields.string("text") ?: contentText(fields["content"]) ?: fields.string("message") ?: fields.string("result").orEmpty()

/** The owner's words when [row] is one of Orbit's own calls they answered with "Chat about this" (OwnerChatReply). */
internal fun ownerChatWords(row: TranscriptRow): String? {
    val result = row.result ?: return null
    val isError = result.fields.string("isError") == "true" || result.fields.string("is_error") == "true"
    return OwnerChatReply.words(row.event.fields.string("name") ?: row.event.fields.string("toolName"),
        contentText(result.fields["content"]) ?: result.fields.string("result"), isError)
}

/** The tasks the loaded create calls wrote (canonical ids): what their rows draw as cards, and what a reply's own lone link to one is
 *  not drawn as a second card for ([io.orbitd.android.text.CreatedTasks]). */
internal fun createdTaskIds(events: List<RunEvent>): Set<String> {
    val creates = events.filter { it.type == "tool_use" && (it.fields.string("name") ?: it.fields.string("toolName")) in ToolReceiptLinks.createTools }
        .mapNotNull { it.toolId() }.toSet()
    if (creates.isEmpty()) return emptySet()
    return events.asSequence()
        .filter { it.type == "tool_result" && it.toolId() in creates }
        .filterNot { it.fields.string("isError") == "true" || it.fields.string("is_error") == "true" }
        .flatMap { TaskLinkPlacement.created(ToolReceiptLinks.written(contentText(it.fields["content"]) ?: it.fields.string("result"))) }
        .map { it.id }.toSet()
}

internal fun contentText(value: JsonElement?): String? = when (value) {
    null, JsonNull -> null
    is JsonPrimitive -> value.content
    is JsonArray -> value.mapNotNull { block ->
        val obj = block as? JsonObject
        when (obj?.string("type")) { "image" -> null; "text" -> obj.string("text"); else -> contentText(block) }
    }.joinToString("\n").ifEmpty { null }
    is JsonObject -> if (value["content"] is JsonArray) contentText(value["content"]) else value.toString()
}
internal fun contentImages(value: JsonElement?): List<String> = when (value) {
    is JsonObject -> if (value["content"] is JsonArray) contentImages(value["content"]) else if (value.string("type") == "image") {
        val source = value["source"] as? JsonObject
        val data = source?.string("data") ?: value.string("data")
        if (!data.isNullOrEmpty()) listOf("data:${source?.string("media_type") ?: value.string("mimeType") ?: "image/png"};base64,$data") else emptyList()
    } else emptyList()
    is JsonArray -> value.flatMap { contentImages(it) }
    else -> emptyList()
}

/** [folded] is the later `thinking` blocks folded into this one's row (A06-11): the row keeps the first block's identity. [steer]: how
 * the row's message came out, when it is one of the reader's steers ([SteerDelivery.outcomes]) — said under it. [steps]: the rows a
 * steps line stands for ([Steps.group]), the first one's event its identity. [exchanges]: the turns Orbit opened that this row folds
 * ([ExchangeFold.fold]), the first one's opening event its identity. */
@Immutable
internal data class TranscriptRow(val event: RunEvent, val result: RunEvent? = null, val children: List<TranscriptRow> = emptyList(),
    val folded: List<RunEvent> = emptyList(), val steer: SteerOutcome? = null, val steps: List<TranscriptRow> = emptyList(),
    val exchanges: List<FoldedExchange> = emptyList(), val awaitsTranslation: Boolean = false) {
    val key: String get() = "event:${event.seq}"
    fun contains(seq: Long): Boolean = event.seq == seq || result?.seq == seq || folded.any { it.seq == seq } || children.any { it.contains(seq) } ||
        steps.any { it.contains(seq) } || exchanges.any { ex -> ex.rows.any { it.contains(seq) } }
}

/** Project only durable changes. Live text and tool snapshots are passed to their own row. [holdsSteers]: a window that reaches the
 * live tail draws the reader's steers where their delivery settled and leaves out the ones nothing has read yet, which the tray above
 * the composer holds ([SteerDelivery.place], settled by the queue's [receipts] too). A window short of the tail cannot see how a steer
 * near its end came out, so it draws each where it was sent, as history always was. */
internal fun transcriptRows(events: List<RunEvent>, receipts: List<JsonObject> = emptyList(), holdsSteers: Boolean = true): List<TranscriptRow> {
    // Project an unexplained end as a readable error with the original anchor. A bounded page
    // starting mid-turn cannot prove there was no earlier reply, so wait for an ordinary user or boundary.
    // A steer joins the current turn; it cannot establish the start of a truncated one.
    var knownTurn = false
    var accountedFor = false
    val unexplained = mutableSetOf<Long>()
    events.forEach { event ->
        when (event.type) {
            "user" -> if (event.fields["steer"] != JsonPrimitive(true)) knownTurn = true
            "assistant", "error", "auth_error", "auto_retry", "interrupt" -> accountedFor = true
            "turn_end" -> {
                val subtype = event.fields.string("subtype").orEmpty()
                val authoritativeStatus = event.fields.string("status") in setOf("PENDING", "RUNNING", "SUCCEEDED", "FAILED", "CANCELLED", "AWAITING_INPUT", "INTERRUPTED")
                if (knownTurn && !accountedFor && !authoritativeStatus && subtype.isNotEmpty() && subtype !in setOf("success", "completed")) unexplained += event.seq
                accountedFor = false; knownTurn = true
            }
        }
    }
    val engine = EngineReading(events)
    val awaiting = awaitingTranslation(events)
    // What is drawn: the events, with a stand-in for each sub-agent call older than the loaded window (withStandIns).
    val drawn = withStandIns(events)
    val knownTools = drawn.filter { it.type == "tool_use" }.mapNotNull { it.toolId() }.toSet()
    fun parent(event: RunEvent) = event.parent()?.takeIf(knownTools::contains)
    val results = drawn.filter { it.type == "tool_result" && it.toolId() != null }
        .associateBy { parent(it) to it.toolId() }
    val usedResults = mutableSetOf<Long>()
    // The runner's launch pair for a bg_run job (BgJob.isRunnerJobLaunch): the job's card is its bg_run call, so neither half draws.
    val runnerJobLaunches = drawn.filter { it.type == "tool_use" && BgJob.isRunnerJobLaunch(it.fields.string("name"), it.toolId(), it.fields["input"]) }
        .mapNotNull { it.toolId() }.toSet()
    // Only where rows stand moves: what each event says about its turn is still read in the order it happened.
    val grouped = (if (holdsSteers) SteerDelivery.place(drawn, receipts).drawn else drawn).groupBy(::parent)
    // How each of the reader's steers came out — but one the engine dropped unread, which a window short of the tail still draws.
    val outcomes = SteerDelivery.outcomes(events, receipts)
    fun steer(e: RunEvent) = if (!SteerDelivery.readersSteer(e)) null
        else (e.turnId?.let { outcomes[ObjectId.canonical(it) ?: it] } ?: SteerOutcome(e.fields.string("delivery")))
            .takeIf { it.delivery != SteerDelivery.WITHDRAWN }
    fun rows(parent: String?, visited: Set<String>): List<TranscriptRow> {
        return grouped[parent].orEmpty().mapNotNull { e ->
            if (e.seq in unexplained) return@mapNotNull TranscriptRow(e.copy(type = "error", payload = buildJsonObject {
                put("text", "This turn ended without a reply — send the message again to retry.")
            }))
            if (e.seq in engine.rows) return@mapNotNull engine.rows[e.seq]?.let(::TranscriptRow)
            // Lifecycle, background-state and composer-suggestion events never draw a transcript row (iOS `TranscriptReducer`, web
            // `Transcript.tsx`): `background_task` updates the background tray, job cards and task progress instead, and
            // `prompt_suggestion` is offered in the composer (`Transcript.promptSuggestion`).
            if (e.type in setOf("turn_end", "status", "user_delivery", "init", "system", "result", "background_task", "prompt_suggestion")) return@mapNotNull null
            // A block the provider closed empty, with nothing this device streamed into it, draws no row (iOS 471b2afbb): a cold
            // read of claude's transcript would otherwise be a wall of blank "Thinking" lines.
            if (e.type == "thinking" && e.body().isEmpty()) return@mapNotNull null
            if (e.type == "tool_result" && e.seq in usedResults) return@mapNotNull null
            if (e.type in setOf("tool_use", "tool_result") && e.toolId() in runnerJobLaunches) return@mapNotNull null
            val result = if (e.type == "tool_use") engine.toolFailures[e.toolId()]?.takeIf { e.parent().isNullOrEmpty() }
                ?: results[parent to e.toolId()] else null
            result?.let { usedResults += it.seq }
            val id = e.toolId()
            val children = if (e.type == "tool_use" && id != null && id !in visited) rows(id, visited + id) else emptyList()
            TranscriptRow(e, result, children, steer = steer(e), awaitsTranslation = e.seq in awaiting)
        }.let(::foldThinking)
    }
    // Results may precede calls in a restored partial window; suppress matched results independent of order.
    drawn.filter { it.type == "tool_use" }.forEach { e -> results[parent(e) to e.toolId()]?.let { usedResults += it.seq } }
    return rows(null, emptySet())
}

/** The runner's key for a Claude workflow agent's call: `<Workflow call id>:workflow-agent:<agent id>` (runner-go
 * claude_workflow_transcript.go). */
private const val WORKFLOW_AGENT_KEY = ":workflow-agent:"

/**
 * [events] with a stand-in `tool_use` for each call a sub-agent's events nest under that is older than the loaded window (a tail
 * page that starts in the middle of a long workflow or Agent run), placed just before the first of them. Without it the agent's
 * replies and steps drew as the session's own, and the result it handed back as a raw "Tool output" row. Web parity: Transcript.tsx
 * `standInCall`. A workflow agent's key names its Workflow call, so that one stands in too, as a Workflow; a workflow agent's result
 * with nothing else loaded still gets its card. Loading the older page brings the real call, and the stand-in is not made again.
 */
internal fun withStandIns(events: List<RunEvent>): List<RunEvent> {
    val known = events.filter { it.type == "tool_use" }.mapNotNullTo(HashSet()) { it.toolId() }
    fun missing(e: RunEvent): Boolean {
        val parent = e.parent()
        if (parent.isNullOrEmpty()) return false
        if (parent !in known) return true
        val id = e.toolId()
        return e.type == "tool_result" && id != null && id !in known && id.startsWith(parent + WORKFLOW_AGENT_KEY)
    }
    if (events.none(::missing)) return events
    val out = ArrayList<RunEvent>(events.size + 4)
    fun standIn(id: String, at: RunEvent, childId: String?) {
        if (!known.add(id)) return
        val cut = id.indexOf(WORKFLOW_AGENT_KEY)
        val workflow = if (cut > 0) id.substring(0, cut) else null
        if (workflow != null) standIn(workflow, at, id)
        out += RunEvent("tool_use", at.seq, buildJsonObject {
            put("id", id)
            put("name", if (childId?.startsWith(id + WORKFLOW_AGENT_KEY) == true) "Workflow" else "Agent")
            put("input", buildJsonObject {})
            workflow?.let { put("parentToolUseId", it) }
        }, turnId = at.turnId, ts = at.ts)
    }
    for (e in events) {
        val parent = e.parent()
        if (!parent.isNullOrEmpty()) {
            val id = e.toolId()
            standIn(parent, e, id.takeIf { e.type == "tool_use" || e.type == "tool_result" })
            if (e.type == "tool_result" && id != null && id.startsWith(parent + WORKFLOW_AGENT_KEY)) standIn(id, e, null)
        }
        out += e
    }
    return out
}

/**
 * Settings › Translation (2A, web `awaitsTranslation`): the agent's own replies in a turn opened by a message the owner wrote with
 * translation on, that carry no translation yet — the server translates each once its block is stored, so one is on its way. A
 * sub-agent's report to its caller is never translated.
 */
internal fun awaitingTranslation(events: List<RunEvent>): Set<Long> {
    val awaiting = mutableSetOf<Long>()
    var translated = false
    events.forEach { e ->
        when (e.type) {
            "user" -> if (e.parent().isNullOrEmpty() && e.fields["steer"] != JsonPrimitive(true)) Translation.turn(e.fields["translation"])?.let {
                translated = it.state == Translation.TurnState.DONE || it.state == Translation.TurnState.SENT_AS_WRITTEN
            }
            "assistant" -> if (translated && e.parent().isNullOrEmpty() && e.fields["translation"] == null) awaiting += e.seq
            "turn_end" -> translated = false
        }
    }
    return awaiting
}

/**
 * What the engine's own reports turn into, read in event order the way OrbitKit's `TranscriptReducer`
 * folds them: a `system` event's notice is a notice row, a recoverable diagnostic a diagnostic row (its
 * repeats counted on it), its stderr an error row (repeats folded as "×N", continuation lines joined, a
 * tool's failure settling that call), and a reply or error event that is really the provider failing
 * becomes an error row or an auto-retry row. A Claude region error draws as OrbitKit's `appendError` draws
 * it (docs/claude-region-check-contract.md §9, §10; web `claudeRegionErrorLine`): a refusal draws no row —
 * the held session's card says it, with its ways out — and its turn counts as answered; a turn stopped by a
 * confirmed flip has no card, and says its sentence without the code.
 */
internal class EngineReading(events: List<RunEvent>) {
    /** Each listed event's own row in its place, or null where it draws none (silent, benign, folded). */
    val rows = HashMap<Long, RunEvent?>()
    /** Top-level calls an engine failure on stderr settled: the failure stands as their result. */
    val toolFailures = HashMap<String, RunEvent>()

    private class Stderr(val event: RunEvent, var message: String)
    private class Diagnostic(val event: RunEvent, val diagnostic: EngineStderr.Diagnostic) { var repeats = 1 }
    private class Failure(val seq: Long, val toolId: String, var message: String)
    private class Retry(val event: RunEvent, val message: String, val quota: Boolean, val afterUserMsg: Boolean) {
        var stale = false
        /** Identical failures in a row this card stands for, and the newest of them (web `times`). */
        var times = 1
        var lastSeq = event.seq
    }

    init {
        val stderrRows = mutableListOf<Stderr>()
        val diagnosticRows = mutableListOf<Diagnostic>()
        val failures = mutableListOf<Failure>()
        val retries = mutableListOf<Retry>()
        val seen = HashMap<String, Triple<Stderr, String, Int>>()
        val diagnosticsSeen = HashMap<String, Diagnostic>()
        var legacyWithheld: RunEvent? = null
        var legacyCount = 0
        var lastStderr: Triple<Stderr, Long, Boolean>? = null
        var lastFailure: Failure? = null
        val open = LinkedHashMap<String, String>()
        var lastRow: RunEvent? = null
        // Sign-in failures the conversation moved past (web `settled`, OrbitKit `TranscriptSettlement`): superseded by a later
        // message or failure, resolved once the agent worked again. The account switches beside them mute once anything follows.
        var openAuth: RunEvent? = null
        var openAuthText = ""
        val settledAuth = LinkedHashMap<Long, Pair<RunEvent, Boolean>>()
        val switches = mutableListOf<Pair<RunEvent, String>>()
        val settledSwitches = mutableSetOf<Long>()
        val openSwitches = mutableListOf<Long>()
        // Orbit's own models stopped the turn: the card stands until the conversation moves on (web `liveFreeModel`).
        var openStop: RunEvent? = null
        fun stopRow(e: RunEvent, stale: Boolean) { rows[e.seq] = e.row("orbit_stop") { put("code", e.fields.string("code")); put("text", e.body()); put("stale", stale) } }
        fun movedOn() { openStop?.let { stopRow(it, stale = true) }; openStop = null }
        fun settleSwitches() { settledSwitches += openSwitches; openSwitches.clear() }
        fun supersede() { openAuth?.let { settledAuth.putIfAbsent(it.seq, it to false) } }
        fun authFailed(e: RunEvent, text: String) {
            val prev = openAuth
            if (prev != null && prev.seq !in settledAuth && lastRow?.seq == prev.seq && openAuthText == text) {
                rows[prev.seq] = null
                openAuth = e
                return
            }
            supersede()
            openAuth = e
            openAuthText = text
        }
        fun agentWorked() { openAuth?.let { settledAuth[it.seq] = it to true }; openAuth = null; openAuthText = ""; settleSwitches(); movedOn() }
        fun retry(e: RunEvent, message: String, quota: Boolean) {
            // The same failure again, straight after the last one, is the same outage: one card, counted
            // (docs/mocks/agy-network-issue-retry). The repeat draws no row of its own.
            val last = retries.lastOrNull()
            if (last != null && !last.stale && lastRow?.seq == last.lastSeq && last.message == message && last.quota == quota) {
                last.times++; last.lastSeq = e.seq; rows[e.seq] = null; lastRow = e
                return
            }
            last?.stale = true
            val afterUserMsg = lastRow?.let { it.type == "user" && it.personWords().isNotBlank() } == true
            retries += Retry(e, message, quota, afterUserMsg); lastRow = e
        }
        // The ladder's order is OrbitKit's: a sign-in failure is not this row's to draw at all.
        fun selfHealing(e: RunEvent, message: String): Boolean = when {
            EngineAuth.isAuthErrorText(message) -> false
            EngineErrors.isUsageLimitErrorText(message) -> { retry(e, message, quota = true); true }
            EngineErrors.isRetryableApiErrorText(message) -> { retry(e, message, quota = false); true }
            else -> false
        }
        events.forEach { e ->
            val legacy = e.type == "system" && e.fields.string("subtype") == "secret_patch_withheld" &&
                e.fields.string("path")?.let { path -> listOf(
                    "Orbit is still checking this runner's checkouts for a secret the owner removed, so it left this diff out of what it reports for now. Nothing in the file is known to hold a secret; its diff shows again with the session's next report.",
                    "Orbit could not read its record of files that held a secret's value on this runner, so it left this diff out of what it reports. Nothing in the file is known to hold a secret."
                ).any { e.fields.string("notice") == "$path: $it" } } == true
            if (!legacy || legacyWithheld?.turnId != e.turnId) { legacyWithheld = null; legacyCount = 0 }
            // A tool call can sit between a stderr line and its continuation; anything else ends the log.
            if (e.type !in setOf("system", "tool_use", "tool_result")) { lastStderr = null; lastFailure = null }
            if (!e.parent().isNullOrEmpty() && e.type in setOf("assistant", "thinking", "tool_use", "tool_result")) {
                // A provider error inside a sub-agent is part of what it did, not a card asking anyone to retry.
                val text = e.fields.string("text") ?: e.fields.string("content") ?: ""
                if (e.type == "assistant" && (EngineErrors.isApiErrorText(text) || EngineErrors.isUsageLimitErrorText(text) ||
                        EngineAuth.isAuthErrorText(text))) rows[e.seq] = e.row("error") { put("text", text) }
                return@forEach
            }
            when (e.type) {
                "tool_use" -> { e.toolId()?.let { open[it] = e.fields.string("name") ?: e.fields.string("toolName") ?: "tool" }; lastRow = e; agentWorked() }
                "tool_result" -> { val id = e.toolId(); if (id != null) open.remove(id) else open.keys.lastOrNull()?.let { open.remove(it) } }
                "user" -> { movedOn(); retries.lastOrNull()?.stale = true; lastRow = e; supersede(); settleSwitches() }
                "assistant" -> {
                    val text = e.fields.string("text") ?: e.fields.string("content") ?: ""
                    if (!selfHealing(e, text)) {
                        if (EngineAuth.isAuthErrorText(text)) authFailed(e, text)
                        else if (EngineErrors.isApiErrorText(text)) rows[e.seq] = e.row("error") { put("text", text) }
                        else if (text.isNotBlank()) agentWorked()
                        lastRow = e
                    }
                }
                "error" -> if (OrbitModels.isStop(e.fields.string("code")) && e.parent().isNullOrEmpty()) {
                    movedOn(); retries.lastOrNull()?.stale = true
                    openStop = e; stopRow(e, stale = false); lastRow = e
                } else {
                    val message = e.fields.string("message") ?: e.fields.string("error") ?: e.fields.string("text") ?: "error"
                    when (val region = ClaudeRegion.errorLine(message)) {
                        ClaudeRegion.ErrorLine.Refusal -> rows[e.seq] = null
                        is ClaudeRegion.ErrorLine.Stopped -> { rows[e.seq] = e.row("error") { put("text", region.sentence) }; lastRow = e }
                        ClaudeRegion.ErrorLine.NotRegion -> if (!selfHealing(e, message)) {
                            if (EngineAuth.isAuthErrorText(message)) authFailed(e, message)
                            lastRow = e
                        }
                    }
                }
                "thinking", "interrupt" -> lastRow = e
                "system" -> {
                    // A new engine run: as on web, a diagnostic it reports again starts a row of its own.
                    if (e.fields.string("subtype") == "resumed") { lastStderr = null; lastFailure = null; diagnosticsSeen.clear() }
                    // The main checkout's card and its action lines (docs/main-checkout-git-contract.md §7) are rows of their own; their
                    // `notice` text is what a client without them draws.
                    when (e.fields.string("noticeKind")) {
                        MainCheckout.NOTICE_CHANGED, MainCheckout.NOTICE_RESULT -> {
                            val card = e.fields.string("noticeKind") == MainCheckout.NOTICE_CHANGED
                            val readable = if (card) MainCheckout.changedNotice(e.fields) != null else MainCheckout.resultNotice(e.fields) != null
                            if (readable) {
                                rows[e.seq] = e.copy(type = if (card) MainCheckout.ROW_CARD else MainCheckout.ROW_RESULT)
                                lastRow = e
                                return@forEach
                            }
                        }
                    }
                    // The session went on from here on another engine: a plain line of its own.
                    if (EngineSwitch.line(e.fields) != null) {
                        rows[e.seq] = e.copy(type = EngineSwitch.ROW)
                        lastRow = e
                        return@forEach
                    }
                    // A deliberate heads-up wins over stderr; legacy temporary secret notices fold into one row.
                    val notice = e.fields.string("notice")?.ifEmpty { null }
                    if (notice != null) {
                        val kind = e.fields.string("noticeKind")
                        val stepsIncomplete = kind == StoredWords.STEPS_INCOMPLETE_NOTICE_KIND
                        val shownNotice = if (stepsIncomplete) StoredWords.STEPS_INCOMPLETE_NOTICE else notice
                        if (legacy) {
                            val first = legacyWithheld ?: e.also { legacyWithheld = it }
                            legacyCount++
                            rows[first.seq] = first.row("notice") { put("text", if (legacyCount == 1) "Orbit held back the diff of 1 file while it checked this runner for a removed secret. No secret was found in it." else "Orbit held back the diffs of $legacyCount files while it checked this runner for a removed secret. No secret was found in them.") }
                            if (first.seq != e.seq) rows[e.seq] = null
                        } else {
                            rows[e.seq] = e.row("notice") {
                                put("text", shownNotice)
                                if (stepsIncomplete) put("stepsIncomplete", true)
                            }
                        }
                        if (kind == "pool-member-switched" || stepsIncomplete) { switches += e to shownNotice; openSwitches += e.seq }
                        lastRow = e
                        return@forEach
                    }
                    val diagnostic = EngineStderr.recoverableDiagnostic(e.fields)
                    if (diagnostic != null) {
                        // A repeat bumps the first row's count (web `diagnosticSeen`): codex retries a failed catalog refresh on every
                        // later model request, so one incident logs its line again and again.
                        val first = diagnosticsSeen[diagnostic.key]
                        if (first != null) { first.repeats++; rows[e.seq] = null } else {
                            diagnosticsSeen[diagnostic.key] = Diagnostic(e, diagnostic).also { diagnosticRows += it }
                            lastRow = e
                        }
                        lastStderr = null; lastFailure = null
                        return@forEach
                    }
                    rows[e.seq] = null
                    val line = e.fields.string("stderr")?.let(EngineStderr::clean)
                    if (line.isNullOrEmpty() || EngineStderr.isBenign(line)) { lastStderr = null; lastFailure = null; return@forEach }
                    // A failed apply_patch keeps its continuation on the call it settled, even across a sequence gap.
                    lastFailure?.let { failure ->
                        if (!EngineStderr.startsNewLog(line)) { failure.message += "\n$line"; return@forEach }
                    }
                    val toolFailure = EngineStderr.toolFailure(line)
                    val wanted = toolFailure?.tool?.trim()?.lowercase().orEmpty()
                    val call = if (toolFailure == null) null else open.entries.lastOrNull { wanted.isEmpty() || it.value.lowercase() == wanted }?.key
                    if (call != null) {
                        open.remove(call)
                        lastFailure = Failure(e.seq, call, line).also { failures += it }
                        lastStderr = null
                        return@forEach
                    }
                    lastFailure = null
                    lastStderr?.let { (row, seq, continuing) ->
                        if (e.seq > 0 && seq + 1 == e.seq && continuing && !EngineStderr.startsNewLog(line)) {
                            row.message += "\n$line"; lastStderr = Triple(row, e.seq, true); return@forEach
                        }
                    }
                    // A repeat bumps the first row's count: codex re-reports one line on every request.
                    val key = EngineStderr.foldKey(line)
                    val folded = seen[key]
                    if (folded != null) {
                        val (row, first, count) = folded
                        seen[key] = Triple(row, first, count + 1); row.message = "$first ×${count + 1}"
                        lastStderr = Triple(row, e.seq, EngineStderr.canStartContinuation(line))
                        return@forEach
                    }
                    val row = Stderr(e, line).also { stderrRows += it }
                    seen[key] = Triple(row, line, 1)
                    lastStderr = Triple(row, e.seq, EngineStderr.canStartContinuation(line)); lastRow = e
                }
            }
        }
        stderrRows.forEach { row -> rows[row.event.seq] = row.event.row("error") { put("text", row.message) } }
        diagnosticRows.forEach { d -> rows[d.event.seq] = d.event.row("diagnostic") {
            put("label", d.diagnostic.label); put("text", d.diagnostic.line); put("repeats", d.repeats)
            // The one diagnostic the transcript acts on (Codex's missing bubblewrap) is known by these.
            d.diagnostic.component?.let { put("component", it) }; d.diagnostic.code?.let { put("code", it) }
        } }
        failures.forEach { f -> toolFailures[f.toolId] = RunEvent("tool_result", f.seq, buildJsonObject {
            put("toolUseId", f.toolId); put("content", f.message); put("isError", true)
        }) }
        openAuth?.takeIf { it.seq !in settledAuth }?.let { e -> rows[e.seq] = e.row("auth_error") { put("text", openAuthText) } }
        settledAuth.values.forEach { (e, resolved) -> rows[e.seq] = e.row("auth_settled") {
            put("text", e.fields.string("text") ?: e.fields.string("content") ?: e.fields.string("message") ?: e.fields.string("error").orEmpty())
            put("resolved", resolved)
        } }
        switches.filter { it.first.seq in settledSwitches }.forEach { (e, notice) -> rows[e.seq] = e.row("notice") {
            put("text", notice); put("settled", true)
            if (e.fields.string("noticeKind") == StoredWords.STEPS_INCOMPLETE_NOTICE_KIND) put("stepsIncomplete", true)
        } }
        retries.forEach { r -> rows[r.event.seq] = r.event.row("auto_retry") {
            put("text", r.message); put("variant", if (r.quota) "quota" else "apiError")
            put("stale", r.stale); put("afterUserMsg", r.afterUserMsg); put("times", r.times)
        } }
    }

    /** The row an event is read as: its own sequence and anchor, a payload of its own, nothing left to fetch. */
    private fun RunEvent.row(type: String, build: JsonObjectBuilder.() -> Unit) =
        copy(type = type, payload = buildJsonObject(build), truncated = false)
}

/** A signed-out engine's own words (OrbitKit `EngineAuth.isAuthErrorText`): a sign-in remedy, not an API error.
 * A failure of the connection — Cloudflare's block page, a dropped socket — carries the same prefix but is not
 * one: the credentials are intact and it clears on its own, so it is excluded here and retried instead. */
internal object EngineAuth {
    private val en = OrbitL10n(UiLanguage.EN)
    const val PROBE_WAIT_MS = 45_000L
    private val NOT_SIGNED_IN = Regex("\\bnot signed in\\b", RegexOption.IGNORE_CASE)

    fun isAuthErrorText(text: String?): Boolean =
        text != null && !EngineErrors.isConnectionFailureText(text) && text.trimStart().startsWith("Failed to authenticate")

    fun normalizedAccountSlot(account: String?): String =
        account?.trim()?.takeIf { it.isNotEmpty() } ?: "default"

    fun probeAuth(runner: JsonObject?, engine: String, account: String? = null): String? {
        val health = (runner?.get("engines") as? JsonArray)?.filterIsInstance<JsonObject>()
            ?.firstOrNull { it.string("engine") == engine } ?: return null
        val slot = normalizedAccountSlot(account)
        val accounts = (health["accounts"] as? JsonArray)?.filterIsInstance<JsonObject>().orEmpty()
        if (accounts.isNotEmpty()) {
            accounts.firstOrNull { normalizedAccountSlot(it.string("id")) == slot }?.let { return it.string("auth") }
            if (slot != "default") return null
        }
        return health.string("auth")
    }

    fun signedInTitle(engineDisplayName: String, accountLabel: String? = null, runnerName: String? = null, l10n: OrbitL10n = en): String {
        val key = when {
            accountLabel.isNullOrEmpty() -> if (runnerName.isNullOrEmpty()) Sessions.transcriptSignedInTo else Sessions.transcriptSignedInToOn
            runnerName.isNullOrEmpty() -> Sessions.transcriptSignedInToAccount
            else -> Sessions.transcriptSignedInToAccountOn
        }
        return l10n.t(key, mapOf("engine" to engineDisplayName, "account" to accountLabel.orEmpty(), "machine" to runnerName.orEmpty()))
    }

    fun signedInBody(continues: Boolean, l10n: OrbitL10n = en): String =
        l10n.t(if (continues) Sessions.transcriptRunnerReadyContinue else Sessions.transcriptRunnerReady)

    fun isReauthenticated(
        failedIsLoginEngine: Boolean,
        currentIsLoginEngine: Boolean,
        currentEngine: String,
        currentProviderAvailable: Boolean,
        targetAccount: String? = null,
        signedInHere: Boolean = false,
        flippedToSignedIn: Boolean = false,
        switchedAccount: Boolean = false,
        probeAuthState: String? = null,
        failureAtMs: Long? = null,
        errorMessage: String? = null,
        loginState: JsonObject? = null,
        heartbeatAtMs: Long? = null,
        nowMs: Long = System.currentTimeMillis(),
    ): Boolean {
        if (failedIsLoginEngine && !currentIsLoginEngine && currentProviderAvailable) return true
        if (!currentIsLoginEngine) return false
        if (signedInHere || flippedToSignedIn) return true
        val probeSignedInNow = probeAuthState == "yes"
        if (switchedAccount && probeSignedInNow) return true

        val targetSlot = normalizedAccountSlot(targetAccount)
        val relayEngine = loginState?.string("engine") ?: "claude"
        val relaySlot = normalizedAccountSlot(loginState?.string("account"))
        val loginAtMs = loginState?.string("at")?.let { runCatching { java.time.Instant.parse(it).toEpochMilli() }.getOrNull() }
        if (loginState?.string("status") == "done" &&
            relayEngine == currentEngine &&
            relaySlot == targetSlot &&
            failureAtMs != null &&
            loginAtMs != null &&
            loginAtMs >= failureAtMs &&
            (probeSignedInNow || nowMs - loginAtMs < PROBE_WAIT_MS)) {
            return true
        }
        if (errorMessage != null &&
            NOT_SIGNED_IN.containsMatchIn(errorMessage) &&
            probeSignedInNow &&
            failureAtMs != null &&
            heartbeatAtMs != null &&
            heartbeatAtMs > failureAtMs + 5_000L) {
            return true
        }
        return false
    }
}

/**
 * A run of adjacent `thinking` rows as one row that counts them (A06-11; OrbitKit `foldIntoPrecedingThinking`, web `buildNodes`).
 * A provider closes a block per tool call — a DeepSeek turn closes 10 at the median, 51 at p90 — and a row each was a stack of
 * identical lines. Only ADJACENT rows fold: a block either side of a tool call keeps its own row, where it explains that call.
 */
private fun foldThinking(rows: List<TranscriptRow>): List<TranscriptRow> = rows.fold(ArrayList(rows.size)) { out, row ->
    val previous = out.lastOrNull()
    if (row.event.type == "thinking" && previous?.event?.type == "thinking") out[out.lastIndex] = previous.copy(folded = previous.folded + row.event + row.folded)
    else out += row
    out
}

internal fun anchorRow(rows: List<TranscriptRow>, seq: Long): TranscriptRow? =
    rows.firstOrNull { it.contains(seq) } ?: rows.lastOrNull { it.event.seq <= seq } ?: rows.firstOrNull()
