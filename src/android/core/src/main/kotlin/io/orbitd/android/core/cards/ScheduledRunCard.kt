package io.orbitd.android.core.cards

import java.time.LocalDate
import java.time.format.DateTimeFormatter
import java.util.Locale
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
    // Web `SCHEDULED_RUN_COPY`, word for word.
    const val label = "Scheduled run started"
    const val firedLabel = "Condition run started"
    fun run(n: Int) = "Run $n"
    const val asked = "Asked"
    const val firedBecause = "Fired because"
    fun held(duration: String) = "held $duration"
    const val lastRun = "Last run"
    const val firstRun = "None, this is the first"
    const val reported = "Already reported"
    const val nothingReported = "Nothing yet"
    const val baseline = "baseline"
    fun more(n: Int) = "+$n more"
    const val note = "Note"
    const val prompt = "Prompt"
    const val showDetails = "Show details"
    const val hideDetails = "Hide details"
    const val openSchedule = "Open the scheduled task ↗"
    const val planned = "planned"
    const val fired = "fired"
    const val raw = "Show what the agent was handed"
    fun state(state: String): String = when (state) {
        "NO_CHANGE" -> "No change"
        "CHANGED" -> "Changed"
        "FAILED" -> "Failed"
        else -> state
    }

    /** How many reported keys the folded card names before counting the rest (web `SCHEDULED_RUN_FOLDED_KEYS`). */
    const val foldedKeys = 3

    /** The head a card's run is drawn under (web `label` / `firedLabel`). */
    fun head(card: ScheduledRunCard) = if (card.trigger == "CONDITION") firedLabel else label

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

    private val dayFormat = DateTimeFormatter.ofPattern("MMM d", Locale.US)

    /** `Sep 27` for `2026-09-27`: a calendar date, read in no zone (web `scheduledRunDay`). */
    fun day(date: String): String = runCatching { LocalDate.parse(date).format(dayFormat) }.getOrDefault(date)
}
