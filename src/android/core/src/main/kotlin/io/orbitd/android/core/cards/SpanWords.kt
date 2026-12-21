package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Sessions

/**
 * The spans and relative times the English helpers write (`BackgroundWakeCard.duration`, `BgJob.elapsed`, `TurnHeads.span`), in the
 * reader's language (web `spanWords`, OrbitKit `SpanWords`).
 */
object SpanWords {
    private val spanShape = Regex("""^(\d+)([smhdw])(?: (\d+)([smh]))?$""")
    private val countdownShape = Regex("""^in (\d+) (sec|min|hr|days)$""")

    /** `45s`, `3m 12s`, `2h 5m`, `3d 4h`, `2w`. Anything else keeps its own words. */
    fun span(text: String, l10n: OrbitL10n = englishWords): String = known(text, l10n) ?: text

    /** `just now`, `5m ago`, `1w ago`. Anything else, an older line's date among it, keeps its own words. */
    fun ago(text: String, l10n: OrbitL10n = englishWords): String {
        if (text == "just now") return l10n.t(Sessions.ownerRequestJustNow)
        val span = text.takeIf { it.endsWith(" ago") }?.let { known(it.removeSuffix(" ago"), l10n) } ?: return text
        return l10n.t(Sessions.ownerRequestAgo, mapOf("span" to span))
    }

    /** `in 27 sec`, `in 11 min`, `in 2 hr`, `in 3 days`. Anything else keeps its own words. */
    fun countdown(text: String, l10n: OrbitL10n = englishWords): String {
        val (count, unit) = countdownShape.matchEntire(text)?.destructured ?: return text
        val key = when (unit) {
            "sec" -> Sessions.transcriptInSeconds
            "min" -> Sessions.transcriptInMinutes
            "hr" -> Sessions.transcriptInHours
            else -> Sessions.transcriptInDays
        }
        return l10n.t(key, mapOf("count" to count))
    }

    private fun known(span: String, l10n: OrbitL10n): String? {
        val (count, unit, rest, restUnit) = spanShape.matchEntire(span)?.destructured ?: return null
        return when (unit + restUnit) {
            "s" -> l10n.t(Sessions.ownerRequestSpanSeconds, mapOf("count" to count))
            "m" -> l10n.t(Sessions.ownerRequestSpanMinutes, mapOf("count" to count))
            "ms" -> l10n.t(Sessions.transcriptSpanMinutesSeconds, mapOf("minutes" to count, "seconds" to rest))
            "h" -> l10n.t(Sessions.ownerRequestSpanHours, mapOf("count" to count))
            "hm" -> l10n.t(Sessions.ownerRequestSpanHoursMinutes, mapOf("hours" to count, "minutes" to rest))
            "d" -> l10n.t(Sessions.ownerRequestSpanDays, mapOf("count" to count))
            "dh" -> l10n.t(Sessions.ownerRequestSpanDaysHours, mapOf("days" to count, "hours" to rest))
            "w" -> l10n.t(Sessions.transcriptSpanWeeks, mapOf("count" to count))
            else -> null
        }
    }
}
