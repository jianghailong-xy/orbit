package io.orbitd.android.wiki

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Wiki
import java.time.Instant

// The server's runs on the Wiki page (design §2.2, mock 35 ④⑤; contract `jobs.read`, P9) — a port of the web's
// `src/web/src/lib/wikiRuns.ts` and OrbitKit `WikiRunsLogic`, word for word: the Runs band's rows — what kind of
// run, where it stands, how far it got and where it waits — and a run's call log, one model call a row. Both are
// held to `src/shared/src/wiki-server-execution.fixture.json` (`WikiServerExecutionFixtureTest` here,
// `lib/wikiRuns.test.ts` and `WikiServerExecutionCopyParityTests` at the other two ends).

/** Every word the Runs band, a run's page and the System model's state say. */
internal object WikiRunsCopy {
    fun runs(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runsTitle)
    val runs: String get() = runs(wikiEnL10n)
    fun none(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runsNone)
    val none: String get() = none(wikiEnL10n)

    /** What a kind of run is called (`WIKI_RUN_KINDS`). */
    fun kind(kind: String?, l10n: OrbitL10n = wikiEnL10n) = when (kind) {
        "verify" -> l10n.t(Wiki.runKindVerify); "articles" -> l10n.t(Wiki.runKindArticles); "import" -> l10n.t(Wiki.runKindImport)
        "plan_draft" -> l10n.t(Wiki.runKindPlanDraft); "plan_revise" -> l10n.t(Wiki.runKindPlanRevise); "docs_build" -> l10n.t(Wiki.runKindDocsBuild)
        "maintain" -> l10n.t(Wiki.runKindMaintain); "smoke" -> l10n.t(Wiki.runKindSmoke); "docs_follow" -> l10n.t(Wiki.runKindDocsFollow)
        else -> ""
    }

    fun queued(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runQueued)
    val queued: String get() = queued(wikiEnL10n)
    fun running(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runRunning)
    val running: String get() = running(wikiEnL10n)
    fun waitingRunner(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runWaitingRunner)
    val waitingRunner: String get() = waitingRunner(wikiEnL10n)
    fun waitingModel(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runWaitingModel)
    val waitingModel: String get() = waitingModel(wikiEnL10n)
    fun done(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runDone)
    val done: String get() = done(wikiEnL10n)
    fun failed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runFailed)
    val failed: String get() = failed(wikiEnL10n)
    fun cancelled(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runCancelled)
    val cancelled: String get() = cancelled(wikiEnL10n)
    fun nextInLine(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runNextInLine)
    val nextInLine: String get() = nextInLine(wikiEnL10n)
    fun starting(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runStarting)
    val starting: String get() = starting(wikiEnL10n)
    fun noResult(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runNoResult)
    val noResult: String get() = noResult(wikiEnL10n)
    fun runsAhead(count: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runsAhead, mapOf("count" to count))
    fun waited(duration: String, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runWaited, mapOf("duration" to duration))
    fun retryingIn(duration: String, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runRetryingIn, mapOf("duration" to duration))
    fun callsEnded(ended: Int, of: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runCallsEnded, mapOf("ended" to ended, "total" to of))
    fun nextCall(ahead: Int, waited: String, l10n: OrbitL10n = wikiEnL10n) = if (ahead == 0)
        l10n.t(Wiki.runNextCallFirst, mapOf("duration" to waited))
    else l10n.t(Wiki.runNextCallAhead, mapOf("ahead" to ahead, "duration" to waited))
    fun calls(count: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runCalls, mapOf("count" to count, "formatted" to WikiArticleCopy.count(count, l10n)))
    fun tokens(count: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runTokens, mapOf("count" to WikiArticleCopy.count(count, l10n)))
    fun took(duration: String, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runTook, mapOf("duration" to duration))
    fun started(ago: String, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runStartedAgo, mapOf("ago" to ago))

    // MARK: the call log

    /** The log itself: the table's name, and the section a run's page lists its calls under. */
    fun callsTitle(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.callsTitle)
    val callsTitle: String get() = callsTitle(wikiEnL10n)
    fun call(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.callCol)
    val call: String get() = call(wikiEnL10n)
    fun callState(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.callStateCol)
    val callState: String get() = callState(wikiEnL10n)
    fun callWaited(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.callWaitedCol)
    val callWaited: String get() = callWaited(wikiEnL10n)
    fun callRan(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.callRanCol)
    val callRan: String get() = callRan(wikiEnL10n)
    fun callTokens(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.callTokensCol)
    val callTokens: String get() = callTokens(wikiEnL10n)
    fun callQueued(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runQueued)
    val callQueued: String get() = callQueued(wikiEnL10n)
    fun callRunning(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runRunning)
    val callRunning: String get() = callRunning(wikiEnL10n)
    fun callDone(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runDone)
    val callDone: String get() = callDone(wikiEnL10n)
    fun callFailed(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runFailed)
    val callFailed: String get() = callFailed(wikiEnL10n)
    fun callCancelled(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runCancelled)
    val callCancelled: String get() = callCancelled(wikiEnL10n)
    const val noValue = "—"
    fun callAhead(ahead: Int, l10n: OrbitL10n = wikiEnL10n) = if (ahead == 0) l10n.t(Wiki.callAheadNext) else l10n.t(Wiki.callAheadCount, mapOf("ahead" to ahead))
    fun retries(count: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.callRetries, mapOf("count" to count))
    fun callTokens(input: Int, output: Int, l10n: OrbitL10n = wikiEnL10n) = "${WikiArticleCopy.count(input, l10n)} → ${WikiArticleCopy.count(output, l10n)}"
    fun ran(duration: String, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.callRan, mapOf("duration" to duration))
    fun foot(calls: Int, input: Int, output: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runFoot, mapOf(
        "calls" to this.calls(calls, l10n),
        "input" to WikiArticleCopy.count(input, l10n),
        "output" to WikiArticleCopy.count(output, l10n),
    ))
    fun soFar(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runSoFar)
    val soFar: String get() = soFar(wikiEnL10n)
    fun showingLast(shown: Int, l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.runShowingLast, mapOf("shown" to shown))

    // MARK: the System model's state (mock 35 ③)

    /** A state as the settings page, Set up and the Runs band say it (`WIKI_MODEL_STATE_WORDS`). */
    fun modelState(state: String?, l10n: OrbitL10n = wikiEnL10n) = when (state) {
        "up" -> l10n.t(Wiki.modelStateUp); "down" -> l10n.t(Wiki.modelStateDown)
        "auth_failed" -> l10n.t(Wiki.modelStateAuthFailed); "unconfigured" -> l10n.t(Wiki.modelStateUnconfigured)
        "worker_not_running" -> l10n.t(Wiki.modelStateWorkerNotRunning); else -> ""
    }

    /** What a maintenance run read of the repository, as its row's tag (`WIKI_RUN_TIER_WORDS`): a run that found another
     * repository's folder read the sessions alone too. */
    fun tier(tier: String?, l10n: OrbitL10n = wikiEnL10n) = when (tier) {
        "git" -> l10n.t(Wiki.runTierGit); "folder" -> l10n.t(Wiki.runTierFolder)
        "sessions", "wrong_repository" -> l10n.t(Wiki.runTierSessions); else -> null
    }

    fun systemModel(l10n: OrbitL10n = wikiEnL10n) = l10n.t(Wiki.systemModel)
    val systemModel: String get() = systemModel(wikiEnL10n)
    /** `System model · qwen3.8-27b-fp8`, or the bare words while no model is named (`wikiSystemModelLabel`). */
    fun systemModelLabel(model: String?, l10n: OrbitL10n = wikiEnL10n) =
        if (model.isNullOrEmpty()) systemModel(l10n) else "${systemModel(l10n)} · $model"
}

/** One run's row on the Runs band (the web's `WikiRunRow`). */
internal data class WikiRunRow(
    val kind: String, val mark: Mark, val tone: Tone, val state: String,
    /** What follows the state, ` · ` between its parts; empty when there is nothing to add. */
    val text: String, val whenText: String,
) {
    /** ok: a green dot; warn: amber, it waits; error: red, it broke; spin: it runs; none: grey. */
    enum class Mark { OK, WARN, ERROR, SPIN, NONE }
    /** plain: the state in the label colour; warn: amber; error: red; muted: grey. */
    enum class Tone { PLAIN, WARN, ERROR, MUTED }
}

/** One row of a run's call log (the web's `WikiCallRow`). */
internal data class WikiCallRow(
    val call: String, val state: String, /** `1 retry`, beside the state, when the call was tried again. */
    val retries: String?, val tone: Tone, val waited: String, val ran: String, val tokens: String,
    /** The phone's second line: `waited 1s · ran 14s · 1,204 → 296 tokens`. */
    val line: String, val error: String?,
) {
    /** ok: green; warn: amber; error: red; run: blue; muted: grey. */
    enum class Tone { OK, WARN, ERROR, RUN, MUTED }
}

/** What a maintenance run read of the repository, as a tag on its row (the web's `WikiRunTier`): the tier's words, and
 * when it read the sessions alone, why. */
internal data class WikiRunTier(val tier: String, val tone: Tone, val reason: String?) {
    /** plain: git; muted: the folder; warn: amber, the code checks wait; error: red, somebody has to set the folder right. */
    enum class Tone { PLAIN, MUTED, WARN, ERROR }
}

internal object WikiRunsLogic {
    /** How a model's state is coloured: up green; down amber — it comes back by itself; the rest red (`wikiModelTone`). */
    enum class ModelTone { UP, WARN, ERROR }
    fun modelTone(state: String?) = when (state) { "up" -> ModelTone.UP; "down" -> ModelTone.WARN; else -> ModelTone.ERROR }

    /** `41s`, `1m 12s`, `6m`, `1h 3m`, `2d 4h` — the web's `wikiDuration`. */
    fun duration(seconds: Double, l10n: OrbitL10n = wikiEnL10n): String {
        val s = maxOf(0L, if (seconds.isFinite()) Math.floor(seconds).toLong() else 0L)
        return when {
            s < 60 -> l10n.t(Wiki.durSeconds, mapOf("s" to s))
            s < 3600 -> {
                val m = s / 60; val rem = s % 60
                if (rem == 0L) l10n.t(Wiki.durMinutes, mapOf("m" to m))
                else l10n.t(Wiki.durMinutesSeconds, mapOf("m" to m, "s" to rem))
            }
            s < 86_400 -> {
                val h = s / 3600; val minutes = (s % 3600) / 60
                if (minutes == 0L) l10n.t(Wiki.durHours, mapOf("h" to h))
                else l10n.t(Wiki.durHoursMinutes, mapOf("h" to h, "m" to minutes))
            }
            else -> {
                val d = s / 86_400; val hours = (s % 86_400) / 3600
                if (hours == 0L) l10n.t(Wiki.durDays, mapOf("d" to d))
                else l10n.t(Wiki.durDaysHours, mapOf("d" to d, "h" to hours))
            }
        }
    }

    /** Seconds from `from` to `to` (an ISO time), or nil when either is not one. */
    private fun between(from: String?, to: String?): Double? {
        val start = RelativeTime.parse(from) ?: return null
        val end = RelativeTime.parse(to) ?: return null
        return maxOf(0.0, RelativeTime.seconds(start, end))
    }
    private fun between(from: String?, now: Instant): Double? {
        val start = RelativeTime.parse(from) ?: return null
        return maxOf(0.0, RelativeTime.seconds(start, now))
    }

    private fun join(parts: List<String?>) = parts.filter { !it.isNullOrEmpty() }.joinToString(" · ")

    /** A failure's first line: what a row has room for. */
    private fun firstLine(text: String?): String? {
        val line = text.orEmpty().split("\n").firstOrNull()?.trim().orEmpty()
        return line.ifEmpty { null }
    }

    /** The run's row (mock 35 ④) — the web's `wikiRunRow`. */
    fun row(job: WikiJob, now: Instant, l10n: OrbitL10n = wikiEnL10n): WikiRunRow {
        val kind = WikiRunsCopy.kind(job.kind, l10n)
        fun ago(iso: String?) = WikiHealthLogic.ago(iso, now, l10n)
        return when (job.state) {
            "queued" -> {
                val retry = if (job.attempts > 0) job.nextAttemptAt?.let { between(now.toString(), it) } else null
                val place = if (retry != null && retry > 0) WikiRunsCopy.retryingIn(duration(retry, l10n), l10n)
                    else job.ahead?.let { if (it == 0) WikiRunsCopy.nextInLine(l10n) else WikiRunsCopy.runsAhead(it, l10n) }
                WikiRunRow(kind, WikiRunRow.Mark.WARN, WikiRunRow.Tone.WARN, WikiRunsCopy.queued(l10n),
                    join(listOf(place, WikiRunsCopy.waited(duration(between(job.createdAt, now) ?: 0.0, l10n), l10n))), ago(job.createdAt))
            }
            "running" -> {
                val progress = job.progress?.let { p ->
                    if (p.done != null && p.total != null) {
                        if (p.step != null) l10n.t(Wiki.runProgressStep, mapOf("step" to p.step, "done" to p.done, "total" to p.total))
                        else l10n.t(Wiki.runProgressCount, mapOf("done" to p.done, "total" to p.total))
                    } else null
                }
                    ?: if (job.calls.total > 0) WikiRunsCopy.callsEnded(job.calls.succeeded + job.calls.failed + job.calls.cancelled, job.calls.total, l10n)
                    else WikiRunsCopy.starting(l10n)
                val next = job.nextCall?.let { WikiRunsCopy.nextCall(it.ahead, duration(between(it.enqueuedAt, now) ?: 0.0, l10n), l10n) }
                WikiRunRow(kind, WikiRunRow.Mark.SPIN, WikiRunRow.Tone.PLAIN, WikiRunsCopy.running(l10n), join(listOf(progress, next)),
                    WikiRunsCopy.started(ago(job.startedAt ?: job.createdAt), l10n))
            }
            "waiting" -> WikiRunRow(kind, WikiRunRow.Mark.WARN, WikiRunRow.Tone.WARN,
                if (job.waitingFor == "model") WikiRunsCopy.waitingModel(l10n) else WikiRunsCopy.waitingRunner(l10n),
                duration(between(job.updatedAt, now) ?: 0.0, l10n), WikiRunsCopy.started(ago(job.startedAt ?: job.createdAt), l10n))
            "succeeded" -> {
                val tokens = job.calls.inputTokens + job.calls.outputTokens
                val took = between(job.startedAt ?: job.createdAt, job.endedAt)
                WikiRunRow(kind, WikiRunRow.Mark.OK, WikiRunRow.Tone.PLAIN, WikiRunsCopy.done(l10n),
                    join(listOf(WikiRunsCopy.calls(job.calls.total, l10n), if (tokens > 0) WikiRunsCopy.tokens(tokens, l10n) else null,
                        took?.let { WikiRunsCopy.took(duration(it, l10n), l10n) })), ago(job.endedAt ?: job.updatedAt))
            }
            "failed" -> WikiRunRow(kind, WikiRunRow.Mark.ERROR, WikiRunRow.Tone.ERROR, WikiRunsCopy.failed(l10n),
                join(listOf(firstLine(job.error) ?: WikiRunsCopy.noResult(l10n), if (job.calls.total > 0) WikiRunsCopy.calls(job.calls.total, l10n) else null)),
                ago(job.endedAt ?: job.updatedAt))
            else -> WikiRunRow(kind, WikiRunRow.Mark.NONE, WikiRunRow.Tone.MUTED, WikiRunsCopy.cancelled(l10n), "",
                ago(job.endedAt ?: job.updatedAt))
        }
    }

    /** The run's tier tag (design §7.4, mock 44 ⑤) — the web's `wikiRunTier`: null for a run that names no tier, any
     * other kind or one before its probe. */
    fun tier(job: WikiJob, l10n: OrbitL10n = wikiEnL10n): WikiRunTier? {
        val repo = job.repo ?: return null
        val tier = WikiRunsCopy.tier(repo.tier, l10n) ?: return null
        return when (repo.tier) {
            "git" -> WikiRunTier(tier, WikiRunTier.Tone.PLAIN, null)
            "folder" -> WikiRunTier(tier, WikiRunTier.Tone.MUTED, null)
            else -> {
                val red = repo.tier == "wrong_repository" || WikiHealthCopy.repoNeedsAttention(repo.reason)
                WikiRunTier(tier, if (red) WikiRunTier.Tone.ERROR else WikiRunTier.Tone.WARN, repo.detail)
            }
        }
    }

    /** The line under a run's call log — the web's `wikiRunFootText`. */
    fun foot(job: WikiJob, l10n: OrbitL10n = wikiEnL10n): String {
        val over = job.state == "succeeded" || job.state == "failed" || job.state == "cancelled"
        var text = WikiRunsCopy.foot(job.calls.total, job.calls.inputTokens, job.calls.outputTokens, l10n)
        if (!over) text += " ${WikiRunsCopy.soFar(l10n)}"
        if (job.requests.isNotEmpty() && job.requests.size < job.calls.total) text += " · ${WikiRunsCopy.showingLast(job.requests.size, l10n)}"
        return text
    }

    private val uuid = Regex("^[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}$")

    /** A unit as the log names it: a uuid cut to its last eight characters (`wikiCallUnit`) — the end, not the start:
     * op ids are time-ordered (v7), so every id made the same minute shares its first eight. */
    fun unit(unit: String) = if (uuid.matches(unit)) unit.takeLast(8) else unit

    /** One row of a run's call log — the web's `wikiCallRow`. */
    fun callRow(call: WikiJobCall, now: Instant, l10n: OrbitL10n = wikiEnL10n): WikiCallRow {
        val waitedFor = if (call.state == "queued") between(call.enqueuedAt, now) else between(call.enqueuedAt, call.startedAt)
        val ranFor = if (call.state == "running") between(call.startedAt, now)
            else if (call.startedAt != null && call.endedAt != null) between(call.startedAt, call.endedAt) else null
        val waited = waitedFor?.let { duration(it, l10n) } ?: WikiRunsCopy.noValue
        val ran = if (call.state == "queued" || ranFor == null) WikiRunsCopy.noValue else duration(ranFor, l10n)
        val tokens = if (call.inputTokens != null && call.outputTokens != null) WikiRunsCopy.callTokens(call.inputTokens, call.outputTokens, l10n)
            else WikiRunsCopy.noValue
        val state: String
        val tone: WikiCallRow.Tone
        when (call.state) {
            "queued" -> { state = call.ahead?.let { WikiRunsCopy.callAhead(it, l10n) } ?: WikiRunsCopy.callQueued(l10n); tone = WikiCallRow.Tone.WARN }
            "running" -> { state = WikiRunsCopy.callRunning(l10n); tone = WikiCallRow.Tone.RUN }
            "succeeded" -> { state = WikiRunsCopy.callDone(l10n); tone = WikiCallRow.Tone.OK }
            "failed" -> { state = WikiRunsCopy.callFailed(l10n); tone = WikiCallRow.Tone.ERROR }
            else -> { state = WikiRunsCopy.callCancelled(l10n); tone = WikiCallRow.Tone.MUTED }
        }
        val line = join(listOf(
            if (waited != WikiRunsCopy.noValue) WikiRunsCopy.waited(waited, l10n) else null,
            if (ran != WikiRunsCopy.noValue) WikiRunsCopy.ran(ran, l10n) else null,
            if (tokens != WikiRunsCopy.noValue) l10n.t(Wiki.runTokens, mapOf("count" to tokens)) else null))
        return WikiCallRow("${call.step} · ${unit(call.unit)}", state, if (call.attempts > 0) WikiRunsCopy.retries(call.attempts, l10n) else null,
            tone, waited, ran, tokens, line, if (call.state == "succeeded" || call.state == "cancelled") null else firstLine(call.error))
    }
}
