package io.orbitd.android.watch

import io.orbitd.android.directory.SessionDisplay
import io.orbitd.android.directory.SessionDisplayState
import io.orbitd.android.core.cards.SpanWords
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.directory.SessionRowIcon
import io.orbitd.android.directory.localizedTip
import java.time.Instant

// How a watch reads on a Following row, its detail and the session's Watching strip: who is being watched, for
// what, how fresh that reading is, and what happens when the condition holds. Transcribed from OrbitKit
// `App/WatchProjection.swift`; pure (`now` is injectable), in the language of the `l10n` it is handed.
//
// None of the Background process vocabulary on purpose (contract §9.2): a watch is a row on the control plane,
// not a process, and a session waiting on one is "Watching".

/** Where a watch's targets stand. */
internal data class WatchProgress(
    /** Targets a leaf the condition names holds for (SATISFIED). */
    val met: Int,
    /** Targets still in the set: everything but GONE. */
    val live: Int,
    /** Targets whose rows were deleted — out of the set, never counted as met (contract §4). */
    val gone: Int,
) {
    companion object {
        fun of(targets: List<WatchTarget>): WatchProgress {
            val met = targets.count { it.state == WatchTargetState.SATISFIED }
            val gone = targets.count { it.state == WatchTargetState.GONE }
            return WatchProgress(met, targets.size - gone, gone)
        }
    }
}

/** How far to trust the progress a watch shows. */
internal enum class WatchFreshness {
    /** Looked at recently enough that evaluation is keeping up. */
    FRESH,
    /** ACTIVE and not looked at for longer than a working evaluator ever leaves it. */
    STALE,
    /** ACTIVE, just created, and not looked at yet. */
    PENDING,
    /** Not evaluated by design: paused or ended. */
    IDLE;

    companion object {
        /** Three minutes without a look means evaluation isn't happening rather than that it's slow. */
        const val STALE_AFTER = 180.0

        fun of(watch: Watch, now: Instant): WatchFreshness {
            if (watch.state != WatchState.ACTIVE) return IDLE
            val looked = WatchTime.parse(watch.lastEvaluatedAt)
            if (looked == null) {
                val created = WatchTime.parse(watch.createdAt) ?: now
                return if (WatchTime.seconds(created, now) > STALE_AFTER) STALE else PENDING
            }
            return if (WatchTime.seconds(looked, now) > STALE_AFTER) STALE else FRESH
        }
    }
}

internal object WatchProjection {
    // MARK: copy

    /** "Watching 7 targets" — what a session waiting on a watch reads as. */
    fun watchingLabel(targets: Int, l10n: OrbitL10n = WATCH_EN) = l10n.t(Projects.watchHeaderTargets, mapOf("count" to targets))

    fun targetCount(n: Int, l10n: OrbitL10n = WATCH_EN) = counted(n, l10n.t(Projects.watchNounTarget, mapOf("count" to n)), l10n)

    /** "3 tasks": a count and the noun it counts in. */
    fun counted(count: Int, noun: String, l10n: OrbitL10n) =
        l10n.t(Projects.watchTargetCount, mapOf("count" to count.toString(), "noun" to noun))

    /** The noun a set of targets counts in: the one kind every target shares, "targets" for a mix. A task's run session is that
     * task here ([waitedOn]). */
    fun targetNoun(watches: List<Watch>, count: Int, l10n: OrbitL10n = WATCH_EN): String {
        val kinds = watches.flatMap { w -> w.targets.map { it.waitedOn.targetKind } }.toSet()
        val noun = if (kinds.size != 1 || WatchTargetKind.UNKNOWN in kinds) Projects.watchNounTarget
            else if (WatchTargetKind.TASK in kinds) Projects.watchNounTask else Projects.watchNounSession
        return l10n.t(noun, mapOf("count" to count))
    }

    private fun aggregatedKind(predicate: WatchPredicate): WatchTargetKind? = when (predicate) {
        is WatchPredicate.All -> predicate.leaf.targetKind
        is WatchPredicate.Any -> predicate.leaf.targetKind
        else -> null
    }

    /** What one watch's condition asks for, over the targets its leaf can read: "all 4 tasks", "any 1 of 4 tasks".
     * A condition this build cannot read states no threshold: the line counts the targets it can see instead. */
    fun thresholdLabel(predicate: WatchPredicate, targets: List<WatchTarget>, watches: List<Watch>,
        l10n: OrbitL10n = WATCH_EN): String {
        val kind = aggregatedKind(predicate)
        val of = kind?.let { k -> targets.count { it.targetKind == k } } ?: targets.size
        val noun = targetNoun(watches, of, l10n)
        if (of == 0) return l10n.t(Projects.watchThresholdNone, mapOf("noun" to noun))
        if (!predicate.isKnown) return counted(of, noun, l10n)
        var needed = of
        if (predicate is WatchPredicate.Any && of > 0) needed = 1
        val params = mapOf("needed" to needed.toString(), "total" to of.toString(), "noun" to noun)
        if (needed == of) return l10n.t(Projects.watchThresholdAll, params)
        if (needed == 1) return l10n.t(Projects.watchThresholdAny, params)
        return l10n.t(Projects.watchThresholdSome, params)
    }

    /** "3 of 7 finished", plus " · 1 gone" when a target was deleted. The denominator is the threshold the
     * condition sets, and the count is left off when one is all it takes. */
    fun progress(watch: Watch, l10n: OrbitL10n = WATCH_EN): String {
        val p = WatchProgress.of(watch.targets)
        val needed = threshold(watch.predicate, watch.targets.filter { it.state != WatchTargetState.GONE }).first
        val params = mapOf("met" to p.met.toString(), "needed" to needed.toString(), "verb" to metWord(watch.predicate, l10n))
        val text = l10n.t(if (needed == 1) Projects.watchProgressVerb else Projects.watchProgressVerbOf, params)
        return if (p.gone > 0) text + WatchCountCopy.SEPARATOR + l10n.t(Projects.watchProgressGone, mapOf("count" to p.gone.toString())) else text
    }

    /** The threshold the condition itself sets, over the targets it can read: (needed, of). */
    fun threshold(predicate: WatchPredicate, targets: List<WatchTarget>): Pair<Int, Int> {
        val kind = aggregatedKind(predicate)
        val of = kind?.let { k -> targets.count { it.targetKind == k } } ?: targets.size
        if (predicate is WatchPredicate.Any && of > 0) return 1 to of
        return of to of
    }

    fun metWord(predicate: WatchPredicate, l10n: OrbitL10n = WATCH_EN): String {
        var leaves = predicate.leaves.toSet()
        // "All of these finish, or any one fails": a failed task has finished, so it counts in the same verb.
        if (leaves == setOf(WatchLeaf.TASK_TERMINAL, WatchLeaf.TASK_FAILED)) leaves = setOf(WatchLeaf.TASK_TERMINAL)
        val leaf = leaves.singleOrNull() ?: WatchLeaf.UNKNOWN
        return l10n.t(when (leaf) {
            WatchLeaf.SESSION_TURN_SETTLED -> Projects.watchLeafSessionTurnSettledMet
            WatchLeaf.SESSION_RUN_TERMINAL -> Projects.watchLeafSessionRunTerminalMet
            WatchLeaf.SESSION_LIFECYCLE_TERMINAL -> Projects.watchMetLifecycle
            WatchLeaf.SESSION_NEEDS_ATTENTION -> Projects.watchNeedAttention
            WatchLeaf.TASK_TERMINAL -> Projects.watchLeafTaskTerminalMet
            WatchLeaf.TASK_FAILED -> Projects.watchLeafTaskFailedMet
            WatchLeaf.TASK_DONE -> Projects.watchLeafTaskDoneMet
            WatchLeaf.UNKNOWN -> Projects.watchTargetMet
        })
    }

    /** The condition as a sentence: "All tasks finish, or any task fails". A watch over one target says "The
     * task finishes" instead. */
    fun condition(predicate: WatchPredicate, targetCount: Int, l10n: OrbitL10n = WATCH_EN): String {
        val text = sentence(predicate, targetCount == 1, false, l10n)
        return text.take(1).uppercase() + text.drop(1)
    }

    private fun sentence(predicate: WatchPredicate, single: Boolean, nested: Boolean, l10n: OrbitL10n): String = when (predicate) {
        is WatchPredicate.All -> clause("all", predicate.leaf, single, l10n)
        is WatchPredicate.Any -> clause("any", predicate.leaf, single, l10n)
        is WatchPredicate.AllOf -> predicate.operands.joinToString(l10n.t(Projects.watchStripAnd)) { sentence(it, single, true, l10n) }.let { if (nested) "($it)" else it }
        is WatchPredicate.AnyOf -> predicate.operands.joinToString(l10n.t(Projects.watchConditionOr)) { sentence(it, single, true, l10n) }.let { if (nested) "($it)" else it }
        is WatchPredicate.Unknown -> l10n.t(UNKNOWN_CONDITION)
    }

    private const val UNKNOWN_CONDITION = Projects.watchConditionUnknown

    private fun clause(quantifier: String, leaf: WatchLeaf, single: Boolean, l10n: OrbitL10n): String {
        val noun = when (leaf.targetKind) {
            WatchTargetKind.TASK -> Projects.watchNounTask
            WatchTargetKind.SESSION -> Projects.watchNounSession
            WatchTargetKind.UNKNOWN, null -> return l10n.t(UNKNOWN_CONDITION)
        }
        // One target: ALL and ANY say the same thing about it.
        val one = !single && quantifier == "all"
        val params = mapOf("noun" to l10n.t(noun, mapOf("count" to if (one) 2 else 1)), "does" to verb(leaf, !one, l10n))
        return l10n.t(if (single) Projects.watchConditionOne else if (one) Projects.watchClauseAll else Projects.watchClauseAny, params)
    }

    private fun verb(leaf: WatchLeaf, singular: Boolean, l10n: OrbitL10n): String = l10n.t(when (leaf) {
        WatchLeaf.SESSION_TURN_SETTLED -> if (singular) Projects.watchLeafSessionTurnSettledOne else Projects.watchVerbTurnSettledMany
        WatchLeaf.SESSION_RUN_TERMINAL -> if (singular) Projects.watchVerbRunTerminalOne else Projects.watchVerbRunTerminalMany
        WatchLeaf.SESSION_LIFECYCLE_TERMINAL -> if (singular) Projects.watchVerbLifecycleOne else Projects.watchVerbLifecycleMany
        WatchLeaf.SESSION_NEEDS_ATTENTION -> if (singular) Projects.watchVerbAttentionOne else Projects.watchNeedAttention
        WatchLeaf.TASK_TERMINAL -> if (singular) Projects.watchLeafTaskTerminalOne else Projects.watchLeafTaskTerminalMany
        WatchLeaf.TASK_FAILED -> if (singular) Projects.watchLeafTaskFailedOne else Projects.watchLeafTaskFailedMany
        WatchLeaf.TASK_DONE -> if (singular) Projects.watchLeafTaskDoneOne else Projects.watchLeafTaskDoneMany
        WatchLeaf.UNKNOWN -> UNKNOWN_CONDITION
    })

    /** What happens when the condition holds. `observerTitle` names the session a RESUME_SESSION watch resumes. */
    fun action(watch: Watch, observerTitle: String?, l10n: OrbitL10n = WATCH_EN): String = when (watch.action) {
        WatchAction.NOTIFY_USER -> l10n.t(Projects.watchActionNotify)
        WatchAction.RESUME_SESSION -> if (observerTitle.isNullOrEmpty()) l10n.t(Projects.watchActionResumeWaiting)
            else l10n.t(Projects.watchActionResume, mapOf("session" to observerTitle))
        WatchAction.UNKNOWN -> l10n.t(Projects.watchActionUnknown)
    }

    /** A span short enough for a row: "45s", "12m", "3h 20m", "23h", "2d 4h", "12d" (the browser's `formatSpan`). */
    fun duration(seconds: Double): String {
        val s = maxOf(0.0, seconds).toInt()
        if (s < 60) return "${maxOf(1, s)}s"
        if (s < 3_600) return "${s / 60}m"
        if (s < 86_400) {
            val h = s / 3_600
            val m = (s % 3_600) / 60
            return if (h < 6 && m > 0) "${h}h ${m}m" else "${h}h"
        }
        val d = s / 86_400
        val h = (s % 86_400) / 3_600
        return if (d < 3 && h > 0) "${d}d ${h}h" else "${d}d"
    }

    // MARK: the console strip's words (the browser's `STRIP_*`, held by `watch-strip.fixture.json`), as catalog keys

    const val STRIP_LABEL = Sessions.transcriptTasksWatching
    const val STRIP_OPEN_TASK = Sessions.pickerOpenTask
    const val STRIP_OPEN_SESSION = Projects.watchStripOpenSession
    const val STRIP_OPEN_COORDINATOR = Projects.watchStripOpenCoordinator

    /** A landing target's word, by how its landing settled, `OPEN` while it has not (the browser's `LANDING_TARGET_WORDS`). */
    val LANDING_WORDS: Map<String, String> = mapOf(
        "OPEN" to Projects.landingStateLanding,
        "LANDED" to Projects.settleFactLanded,
        "ALREADY_LANDED" to Projects.watchLandingAlreadyLanded,
        "MERGED" to Projects.watchLandingMerged,
        "NOTHING_TO_LAND" to Projects.watchLandingNothing,
        "HANDLED" to Projects.watchLandingHandled,
        "DECLINED" to Projects.landingReviewDeclined,
        "CANCELLED" to Projects.watchLandingCancelled,
        "DELETED" to Sessions.pickerDeleted,
    )
    /** The word itself; an outcome this build doesn't know reads as the server spells it. */
    fun landingWord(settledAs: String?, l10n: OrbitL10n = WATCH_EN): String = LANDING_WORDS[settledAs ?: "OPEN"]?.let { l10n.t(it) } ?: settledAs.orEmpty()

    /** The landing outcomes drawn green; every other one, and an open landing, is neutral. */
    val LANDING_SUCCESS: Set<String> = setOf("LANDED", "ALREADY_LANDED", "MERGED")
    const val STRIP_UNREAD = Projects.watchStripUnread
    const val STRIP_NOT_CHECKED = Projects.watchStripNotChecked

    /** What an opened strip says about one watch, in one sentence — "Resumes this session when it finishes, or in
     * 13d at the latest." The browser's `stripSentence`. (The iOS strip no longer draws it; it is held to the
     * shared fixture so the words stay one sentence at both ends.) */
    fun stripSentence(watch: Watch, now: Instant, l10n: OrbitL10n = WATCH_EN): String {
        val live = watch.targets.filter { it.state != WatchTargetState.GONE }
        val clause = if (live.size <= 1) oneTargetVerbs(watch.predicate, l10n)
            ?.let { l10n.t(Projects.watchStripIt, mapOf("does" to it)) } else manyTargetsClause(watch.predicate, l10n)
        val paused = watch.state == WatchState.PAUSED
        val params = mapOf("condition" to (clause ?: l10n.t(STRIP_UNREAD)))
        val expiresAt = WatchTime.parse(watch.expiresAt)
            ?: return l10n.t(if (paused) Projects.watchStripPaused else Projects.watchStripResumes, params)
        val left = WatchTime.seconds(now, expiresAt)
        return if (left > 0) l10n.t(if (paused) Projects.watchStripPausedBy else Projects.watchStripResumesBy,
            params + ("span" to SpanWords.span(duration(left), l10n)))
        else l10n.t(if (paused) Projects.watchStripPausedNow else Projects.watchStripResumesNow, params)
    }

    /** The line an opened strip adds under a watch nobody is checking — "Not checked for 12m — the resume may be
     * late." */
    fun stripStaleLine(watch: Watch, now: Instant, l10n: OrbitL10n = WATCH_EN): String? {
        if (WatchFreshness.of(watch, now) != WatchFreshness.STALE) return null
        val looked = WatchTime.parse(watch.lastEvaluatedAt) ?: WatchTime.parse(watch.createdAt) ?: now
        return l10n.t(STRIP_NOT_CHECKED, mapOf("span" to SpanWords.span(duration(WatchTime.seconds(looked, now)), l10n)))
    }

    /** A leaf in the browser's words for it (`LEAF_COPY`'s `one` and `many`). */
    fun stripVerb(leaf: WatchLeaf, many: Boolean, l10n: OrbitL10n = WATCH_EN): String? = when (leaf) {
        WatchLeaf.SESSION_TURN_SETTLED -> if (many) Projects.watchLeafSessionTurnSettledMany else Projects.watchLeafSessionTurnSettledOne
        WatchLeaf.SESSION_RUN_TERMINAL -> if (many) Projects.watchLeafSessionRunTerminalMany else Projects.watchLeafSessionRunTerminalOne
        WatchLeaf.SESSION_LIFECYCLE_TERMINAL -> if (many) Projects.watchLeafSessionLifecycleTerminalMany else Projects.watchLeafSessionLifecycleTerminalOne
        WatchLeaf.SESSION_NEEDS_ATTENTION -> if (many) Projects.watchLeafSessionNeedsAttentionMany else Projects.watchLeafSessionNeedsAttentionOne
        WatchLeaf.TASK_TERMINAL -> if (many) Projects.watchLeafTaskTerminalMany else Projects.watchLeafTaskTerminalOne
        WatchLeaf.TASK_DONE -> if (many) Projects.watchLeafTaskDoneMany else Projects.watchLeafTaskDoneOne
        WatchLeaf.TASK_FAILED -> if (many) Projects.watchLeafTaskFailedMany else Projects.watchLeafTaskFailedOne
        WatchLeaf.UNKNOWN -> null
    }?.let { l10n.t(it) }

    /** What a condition says of one target, each fact once. Failing is one way of finishing, so an ANY_OF naming
     * both says the one. */
    private fun oneTargetVerbs(predicate: WatchPredicate, l10n: OrbitL10n): String? = when (predicate) {
        is WatchPredicate.All -> stripVerb(predicate.leaf, false, l10n)
        is WatchPredicate.Any -> stripVerb(predicate.leaf, false, l10n)
        is WatchPredicate.AllOf, is WatchPredicate.AnyOf -> {
            val operands = if (predicate is WatchPredicate.AllOf) predicate.operands else (predicate as WatchPredicate.AnyOf).operands
            val parts = operands.map { oneTargetVerbs(it, l10n) }
            if (parts.isEmpty() || parts.any { it == null }) null else {
                val verbs = parts.filterNotNull().distinct().toMutableList()
                if (predicate !is WatchPredicate.AnyOf) verbs.joinToString(l10n.t(Projects.watchStripAnd)) else {
                    if (stripVerb(WatchLeaf.TASK_TERMINAL, false, l10n) in verbs) verbs.removeAll { it == stripVerb(WatchLeaf.TASK_FAILED, false, l10n) }
                    verbs.joinToString(l10n.t(Projects.watchStripOr))
                }
            }
        }
        is WatchPredicate.Unknown -> null
    }

    /** What a condition says of several targets: "all of them finish or any of them fails". */
    private fun manyTargetsClause(predicate: WatchPredicate, l10n: OrbitL10n): String? = when (predicate) {
        is WatchPredicate.All -> stripVerb(predicate.leaf, true, l10n)?.let { l10n.t(Projects.watchStripAllOfThem, mapOf("does" to it)) }
        is WatchPredicate.Any -> stripVerb(predicate.leaf, false, l10n)?.let { l10n.t(Projects.watchStripAnyOfThem, mapOf("does" to it)) }
        is WatchPredicate.AllOf, is WatchPredicate.AnyOf -> {
            val operands = if (predicate is WatchPredicate.AllOf) predicate.operands else (predicate as WatchPredicate.AnyOf).operands
            val parts = operands.map { manyTargetsClause(it, l10n) }
            if (parts.isEmpty() || parts.any { it == null }) null
            else parts.filterNotNull().joinToString(l10n.t(if (predicate is WatchPredicate.AnyOf) Projects.watchStripOr else Projects.watchStripAnd))
        }
        is WatchPredicate.Unknown -> null
    }

    /** A task target's pill, where it itself stands in the task list's words. Null for a session and for a target
     * the watch carries no standing for. */
    fun stripPill(target: WatchTarget, l10n: OrbitL10n = WATCH_EN): WatchTaskPill? {
        val standing = target.targetStatus?.takeIf { target.targetKind == WatchTargetKind.TASK } ?: return null
        return WatchTaskPill.overlay(standing.running, standing.queued, l10n) ?: WatchTaskPill.of(standing.status, l10n)
    }

    /** A session target's standing — a landing says how its landing stands, as its run state reads AWAITING_INPUT for as
     * long as it is open (board docs/mocks/watch-target-landing-word, option A). Any other session is worded as its own row
     * words it (board docs/mocks/session-display-three-states): its first mark (Needs you, Failed, Retrying, On hold…); a
     * released one by how its run ended; a parked one a wake will resume as Will resume, never "Waiting for your reply";
     * else its state, Queued, Running or Idle. From an older server, which sends no facts, the glyph its header draws for
     * its run state. OrbitKit `WatchProjection.stripGlyph`, web `sessionTargetStanding`. */
    fun stripGlyph(target: WatchTarget, l10n: OrbitL10n = WATCH_EN): WatchSessionGlyph? {
        if (target.targetKind != WatchTargetKind.SESSION) return null
        target.targetLanding?.let { landing ->
            val settled = landing.settledAs ?: return WatchSessionGlyph("clock", WatchSessionGlyph.Tone.NEUTRAL, landingWord(null, l10n))
            val word = landingWord(settled, l10n)
            return if (settled in LANDING_SUCCESS) WatchSessionGlyph("checkmark.circle.fill", WatchSessionGlyph.Tone.SUCCESS, word)
            else WatchSessionGlyph("checkmark.circle", WatchSessionGlyph.Tone.NEUTRAL, word)
        }
        val standing = target.targetStatus?.takeIf { target.targetKind == WatchTargetKind.SESSION } ?: return null
        val facts = standing.facts
        val state = SessionDisplay.state(facts)
        if (state != null) {
            SessionDisplay.marks(facts)?.firstOrNull()?.let { return WatchSessionGlyph.of(it, l10n) }
            if (facts.released != true) {
                if (state == SessionDisplayState.IDLE && facts.waitingOn == "WAKE") {
                    return WatchSessionGlyph("eye", WatchSessionGlyph.Tone.NEUTRAL, SessionRowIcon.WILL_RESUME.localizedTip(l10n))
                }
                return WatchSessionGlyph.of(state, l10n)
            }
        }
        return WatchSessionGlyph.of(standing.status, l10n)
    }

    /** The targets an opened strip lists for one watch: the live ones, each once and a task's run session as that task
     * ([waitedOn]), what the condition has already met first. */
    fun stripTargets(watch: Watch): List<WatchTarget> {
        val live = watch.targets.filter { it.state != WatchTargetState.GONE }.map { it.waitedOn }.distinctBy { it.waitedKey }
        return live.filter { it.state == WatchTargetState.SATISFIED } + live.filter { it.state != WatchTargetState.SATISFIED }
    }

    data class StripCounts(val running: Int, val failed: Int, val done: Int, val total: Int)

    /** The numbers the folded line writes about several targets, each counted from where the target itself stands:
     * a task is done when its status is DONE, a session when its turn is over. A target nobody could read is only
     * counted. */
    fun stripCounts(targets: List<WatchTarget>): StripCounts {
        var running = 0; var failed = 0; var done = 0
        for (target in targets) {
            val standing = target.targetStatus ?: continue
            if (standing.running) running += 1
            if (standing.status == "FAILED") failed += 1
            else if (if (target.targetKind == WatchTargetKind.TASK) standing.status == "DONE" else !standing.running && !standing.queued) done += 1
        }
        return StripCounts(running, failed, done, targets.size)
    }

    /** A target by the name this client holds for it, and by kind and short id when it holds none. */
    fun targetTitle(kind: WatchTargetKind, id: String, name: String?, l10n: OrbitL10n = WATCH_EN): String {
        if (!name.isNullOrEmpty()) return name
        return when (kind) {
            WatchTargetKind.SESSION -> "${l10n.t(Sessions.listSession)} ${id.take(8)}"
            WatchTargetKind.TASK -> "${l10n.t(Sessions.ownerRequestTask)} ${id.take(8)}"
            WatchTargetKind.UNKNOWN -> id
        }
    }
}

/** The target as the cards above the composer and the session's watching words count it (OrbitKit `WatchTarget.waitedOn`, the
 * browser's `waitedOn`): a session that runs a task ([WatchTarget.targetTask]) is a target on that task — its id, its title, where it
 * stands — so a task and its run session are one target, drawn on the task's row. Any other target is itself, and so is every target
 * from a server older than the field. */
internal val WatchTarget.waitedOn: WatchTarget get() = targetTask?.let { task ->
    copy(targetKind = WatchTargetKind.TASK, targetResourceId = task.id, targetTitle = task.title, targetStatus = task.status, targetTask = null)
} ?: this

/** One key per target as it is waited on ([waitedOn]), whichever way its id is spelled. */
internal val WatchTarget.waitedKey: String get() = waitedOn.let { "${it.targetKind.name}:${watchKey(it.targetResourceId)}" }

/** A session as an observer: the live watches that resume it when they match (OrbitKit `WatchSessionSummary`). */
internal data class WatchSessionSummary(
    /** Live RESUME_SESSION watches whose observer is the session. Never empty. */
    val watches: List<Watch>,
) {
    private val active get() = watches.filter { it.state == WatchState.ACTIVE }

    /** "Watching 7 targets" — the targets still in the set, each counted once across the ACTIVE watches and a task's run session
     * as that task ([waitedOn]), as the server's own tally counts them — or "Watch paused" when every one of them is paused. */
    val word: String get() = word(WATCH_EN)

    fun word(l10n: OrbitL10n): String {
        if (active.isEmpty()) return l10n.t(Projects.watchHeaderPaused, mapOf("count" to watches.size))
        val seen = active.flatMap { it.targets }.filter { it.state != WatchTargetState.GONE }.map { it.waitedKey }.toSet()
        return WatchProjection.watchingLabel(seen.size, l10n)
    }

    /** One watch's progress, or how many watches there are when there are several. */
    val progress: String get() = progress(WATCH_EN)

    fun progress(l10n: OrbitL10n): String = if (watches.size == 1) WatchProjection.progress(watches[0], l10n)
        else l10n.t(Projects.watchCount, mapOf("count" to watches.size))

    /** The distinct targets still in the set, each counted once across every watch — a task and its run session once
     * ([waitedOn]) — the way its watch names it, which is what a condition's own count reads. */
    private val lineTargets: List<WatchTarget> get() {
        val seen = mutableSetOf<String>()
        return watches.flatMap { it.targets }.filter { it.state != WatchTargetState.GONE }.filter { seen.add(it.waitedKey) }
    }

    /** The one target left that still exists, named however many watches wait on it — a task its run session stands for
     * ([waitedOn]); null when the line counts instead. */
    val lineTarget: WatchTarget? get() = lineTargets.singleOrNull()?.waitedOn

    val lineTargetCount: Int get() = lineTargets.size

    /** The line's middle when it names no lone target: one watch states its own threshold, several count the
     * targets they cover. */
    val lineTargetWord: String get() = lineTargetWord(WATCH_EN)

    fun lineTargetWord(l10n: OrbitL10n): String {
        if (watches.size != 1) return WatchProjection.counted(lineTargetCount, WatchProjection.targetNoun(watches, lineTargetCount, l10n), l10n)
        return WatchProjection.thresholdLabel(watches[0].predicate, lineTargets, watches, l10n)
    }

    /** Tasks created here's sentence over the distinct live targets (`2 running · 1 failed · 4/8 done`), a run session where its
     * task stands. */
    val lineParts: List<WatchCountCopy.Part> get() = lineParts(WATCH_EN)

    fun lineParts(l10n: OrbitL10n): List<WatchCountCopy.Part> {
        val counts = WatchProjection.stripCounts(lineTargets.map { it.waitedOn })
        return WatchCountCopy.parts(counts.running, counts.failed, counts.done, counts.total, l10n)
    }

    /** The strip's one line in one string, as a session list row says it. */
    val rowLine: String get() = rowLine(WATCH_EN)

    fun rowLine(l10n: OrbitL10n): String {
        val target = lineTarget
        val what = if (target != null) WatchProjection.targetTitle(target.targetKind, target.targetResourceId, target.targetTitle, l10n)
            else (listOf(lineTargetWord(l10n)) + lineParts(l10n).map { it.text }).joinToString(WatchCountCopy.SEPARATOR)
        return if (active.isEmpty()) word(l10n) + WatchCountCopy.SEPARATOR + what else l10n.t(Projects.watchRowWatching, mapOf("what" to what))
    }

    /** The watches the Watching card draws (A08-6; OrbitKit `beyondTasks`): those waiting on something that is neither a task nor a
     * task's run session ([waitedOn]). A task the session waits on is an eye in its Tasks card instead. Null when every watch waits on
     * tasks. */
    val beyondTasks: WatchSessionSummary? get() =
        watches.filter { watch -> watch.targets.any { it.state != WatchTargetState.GONE && it.waitedOn.targetKind != WatchTargetKind.TASK } }
            .takeIf { it.isNotEmpty() }?.let(::WatchSessionSummary)

    /** The tasks the live watches wait on, a task's run session as that task ([waitedOn]), for the Tasks card; [name] names a target
     * the watch carries no title for. */
    fun watchedTasks(now: Instant, l10n: OrbitL10n = WATCH_EN, name: (WatchTarget) -> String? = { null }): List<io.orbitd.android.cards.SessionWatchedTask> =
        watches.flatMap { watch ->
            val stale = WatchProjection.stripStaleLine(watch, now) != null
            watch.targets.filter { it.state != WatchTargetState.GONE }.map { it.waitedOn }.filter { it.targetKind == WatchTargetKind.TASK }.map { target ->
                io.orbitd.android.cards.SessionWatchedTask(target.targetResourceId,
                    WatchProjection.targetTitle(WatchTargetKind.TASK, target.targetResourceId, target.targetTitle ?: name(target), l10n),
                    target.targetStatus, stale)
            }
        }

    /** What the Tasks card says above its rows: the unchecked reminder of each watch the Watching card doesn't draw, each once. */
    fun taskStaleLines(now: Instant, l10n: OrbitL10n = WATCH_EN): List<String> = watches
        .filter { watch -> watch.targets.none { it.state != WatchTargetState.GONE && it.waitedOn.targetKind != WatchTargetKind.TASK } }
        .mapNotNull { WatchProjection.stripStaleLine(it, now, l10n) }.distinct()

    companion object {
        /** Null when nothing live will resume the session. */
        fun of(sessionId: String, watches: List<Watch>): WatchSessionSummary? =
            WatchIndex.observing(sessionId, watches).takeIf { it.isNotEmpty() }?.let(::WatchSessionSummary)
    }
}

/** Finding watches in a fetched list (OrbitKit `WatchIndex`). */
internal object WatchIndex {
    /** The live RESUME_SESSION watches that will resume this session. */
    fun observing(sessionId: String, watches: List<Watch>): List<Watch> {
        val key = watchKey(sessionId)
        return watches.filter { resumes(it) && it.observerSessionId?.let(::watchKey) == key }
    }

    /** Every observed session's summary, keyed by [watchKey] of its id. */
    fun summariesByObserver(watches: List<Watch>): Map<String, WatchSessionSummary> {
        val observing = linkedMapOf<String, MutableList<Watch>>()
        for (watch in watches) {
            if (!resumes(watch)) continue
            val observer = watch.observerSessionId ?: continue
            observing.getOrPut(watchKey(observer)) { mutableListOf() }.add(watch)
        }
        return observing.mapValues { WatchSessionSummary(it.value) }
    }

    /** Still live, and resumes its observer when it matches. */
    private fun resumes(watch: Watch) = WatchStateMachine.isLive(watch.state) && watch.action == WatchAction.RESUME_SESSION

    /** A watch by either spelling of its id: a push names its UUID, the API its public id. */
    fun find(id: String, watches: List<Watch>): Watch? {
        val key = watchKey(id)
        return watches.firstOrNull { watchKey(it.id) == key }
    }

    /** Several fetched lists as one: each watch once (the first copy wins), newest first. */
    fun merge(lists: List<List<Watch>>): List<Watch> {
        val seen = mutableSetOf<String>()
        return lists.flatten().filter { seen.add(watchKey(it.id)) }
            .sortedByDescending { WatchTime.parse(it.createdAt) ?: Instant.MIN }
    }
}
