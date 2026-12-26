package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.schedule.ConditionDisplay
import io.orbitd.android.core.schedule.ScheduleDisplay
import java.time.LocalDate
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonObject

/**
 * The turn that opens a scheduled run, drawn as the run it starts instead of the account owner's own bubble (board
 * docs/mocks/scheduled-run-opening-card; web `ScheduledRunCard.tsx` and `lib/scheduledRunOpening.ts`, whose copy this is word for
 * word; shared `scheduled-run-card.ts` `ScheduledRunCard`).
 *
 * That turn is the control plane's `<scheduled-run>` block, then the schedule's prompt, all written for the agent. The card draws
 * what a person reading the run wants: which run it is, what they asked for, what carries over from the runs before (the last
 * result, the keys already reported, the last run's note) and the prompt, folded. The turn itself stays one disclosure away at the
 * foot, verbatim. A run its condition fired says what fired it first.
 *
 * Read off the `scheduledRun` field the control plane records beside the echo (and spreads onto the queued turn's row): a turn
 * whose payload carries none keeps the bubble it always had. Unlike the web there is no reader of the raw text here: a control
 * plane that predates the card drew the bubble, and redrawing those turns from their text is the web's compatibility alone.
 */
data class ScheduledRunCard(
    /** The schedule the run belongs to, or null when the card names none — the link to its page is drawn only when it does. */
    val scheduleId: String?,
    val runNumber: Int,
    val title: String,
    /** `SCHEDULED`, or `CONDITION` for a run its condition fired rather than its clock. */
    val trigger: String,
    /** The planned (or fired) time in the schedule's zone, as the block wrote it: `18:00 Asia/Singapore`. */
    val plannedLocal: String,
    /** The person's own words when they asked for the schedule. */
    val intent: String,
    val lastRun: LastRun?,
    /** The keys reported so far, oldest first as the block lists them; the folded card names the newest. */
    val reported: List<ReportedKey>,
    /** Keys the block counted rather than listed. */
    val reportedMore: Int,
    val note: String?,
    val accessLevel: String?,
    /** A condition run's firing: the condition in words, then the reading and how long it held. */
    val firing: Firing?,
    /** The schedule's prompt: everything after the block. */
    val prompt: String,
) {
    data class LastRun(val state: String, val date: String)
    /** [firstReported] is `YYYY-MM-DD` in the schedule's zone; null for the baseline. */
    data class ReportedKey(val key: String, val firstReported: String?)
    data class Firing(val condition: String, val reading: String, val held: String?)
}

object ScheduledRunCards {
    private val EN = OrbitL10n(UiLanguage.EN)

    // Web `SCHEDULED_RUN_COPY`, key for key.
    const val label = Projects.scheduledRunLabel
    const val firedLabel = Projects.scheduledRunFiredLabel
    fun run(n: Int, l10n: OrbitL10n = EN) = l10n.t(Projects.scheduledRunNumber, mapOf("number" to n.toString()))
    /** "Asked: “Watch the releases”". */
    fun asked(intent: String, l10n: OrbitL10n = EN) = l10n.t(Projects.scheduledRunAsked, mapOf("intent" to intent))
    const val firedBecause = Projects.scheduledRunFiredBecause
    const val lastRun = Projects.scheduledRunLastRun
    const val firstRun = Projects.scheduledRunFirstRun
    const val reported = Projects.scheduledRunReported
    const val nothingReported = Projects.scheduledRunNothingReported
    const val baseline = Projects.scheduledRunBaseline
    fun more(n: Int, l10n: OrbitL10n = EN) = l10n.t(Common.moreCount, mapOf("count" to n.toString()))
    const val note = Sessions.approvalNote
    const val prompt = Projects.scheduleHistoryFieldsPrompt
    const val showDetails = Sessions.approvalShowDetails
    const val hideDetails = Sessions.approvalCoordinatorHideDetails
    const val openSchedule = Projects.scheduledRunOpenSchedule
    const val raw = Projects.scheduledRunRaw
    private val states = mapOf("NO_CHANGE" to Projects.scheduledRunNoChange, "CHANGED" to Projects.scheduleRunStatesChanged,
        "FAILED" to Projects.scheduleRunStatesFailed)
    fun state(state: String, l10n: OrbitL10n = EN): String = states[state]?.let { l10n.t(it) } ?: state

    /** "Run 3 · planned 18:00 Asia/Singapore", "Run 3 · fired 03:12 UTC": the card's footnote. */
    fun meta(card: ScheduledRunCard, l10n: OrbitL10n = EN): String =
        l10n.t(if (card.trigger == "CONDITION") Projects.scheduledRunFired else Projects.scheduledRunPlanned,
            mapOf("run" to run(card.runNumber, l10n), "at" to card.plannedLocal))

    /** What fired a condition run: "Raw used above 90% · 90.4%, held 10 min". */
    fun firingText(firing: ScheduledRunCard.Firing, l10n: OrbitL10n = EN): String =
        "${firing.condition} · " + (firing.held?.let { l10n.t(Projects.scheduledRunHeldReading, mapOf("reading" to firing.reading,
            "duration" to held(it, l10n))) } ?: firing.reading)

    private val heldUnitSeconds = mapOf("s" to 1, "min" to 60, "h" to 3600)

    /** How long a firing was held, which the block says in English ("10 min"), in the reader's language (web `scheduledRunHeld`). */
    fun held(held: String, l10n: OrbitL10n = EN): String {
        val m = Regex("""^(\d+) (s|min|h)$""").find(held) ?: return held
        return ConditionDisplay.durationText(m.groupValues[1].toInt() * heldUnitSeconds.getValue(m.groupValues[2]), l10n)
    }

    /** How many reported keys the folded card names before counting the rest (web `SCHEDULED_RUN_FOLDED_KEYS`). */
    const val foldedKeys = 3

    /** The head a card's run is drawn under (web `label` / `firedLabel`). */
    fun head(card: ScheduledRunCard, l10n: OrbitL10n = EN) = l10n.t(if (card.trigger == "CONDITION") firedLabel else label)

    /** The card the `scheduledRun` field of a turn's payload reads as, or null when it is no card — a payload this does not
     * recognise reads as nothing rather than as half a card, so such a turn keeps the bubble it had (web
     * `parseScheduledRunOpening`'s shape check). */
    fun parse(source: JsonObject): ScheduledRunCard? {
        val runNumber = source.number("runNumber") ?: return null
        val title = source.text("title")?.takeIf { it.isNotEmpty() } ?: return null
        val trigger = source.text("trigger")?.takeIf { it == "SCHEDULED" || it == "CONDITION" } ?: return null
        val reported = mutableListOf<ScheduledRunCard.ReportedKey>()
        (source["reported"] as? JsonArray)?.forEach { row ->
            val key = (row as? JsonObject) ?: return null
            reported += ScheduledRunCard.ReportedKey(key.text("key") ?: return null,
                key.text("firstReported")?.takeIf { it.isNotEmpty() })
        } ?: return null
        val lastRun = source.obj("lastRun")?.let { last ->
            val state = last.text("state")?.takeIf { it in setOf("NO_CHANGE", "CHANGED", "FAILED") } ?: return null
            ScheduledRunCard.LastRun(state, last.text("date").orEmpty())
        }
        val firing = source.obj("firing")?.let { fired ->
            ScheduledRunCard.Firing(fired.text("condition").orEmpty(), fired.text("reading").orEmpty(),
                fired.text("held")?.takeIf { it.isNotEmpty() })
        }
        return ScheduledRunCard(
            scheduleId = source.text("scheduleId")?.takeIf { it.isNotEmpty() },
            runNumber = runNumber,
            title = title,
            trigger = trigger,
            plannedLocal = source.text("plannedLocal").orEmpty(),
            intent = source.text("intent").orEmpty(),
            lastRun = lastRun,
            reported = reported,
            reportedMore = source.number("reportedMore") ?: 0,
            note = source.text("note")?.takeIf { it.isNotEmpty() },
            accessLevel = source.text("accessLevel"),
            firing = firing,
            prompt = source.text("prompt").orEmpty(),
        )
    }

    /** `Sep 27` for `2026-09-27`: a calendar date, read in no zone (web `scheduledRunDay`). */
    fun day(date: String, l10n: OrbitL10n = EN): String = runCatching {
        ScheduleDisplay.dateText(LocalDate.parse(date).atStartOfDay(java.time.ZoneOffset.UTC).toInstant(), "UTC", l10n)
    }.getOrDefault(date)
}
