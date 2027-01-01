package io.orbitd.android.core.i18n

import java.text.DateFormat
import java.text.NumberFormat
import java.time.LocalDate
import java.time.chrono.IsoChronology
import java.time.format.DateTimeFormatter
import java.time.format.DateTimeFormatterBuilder
import java.time.format.FormatStyle
import java.util.Date
import java.util.Locale
import java.util.TimeZone
import kotlin.math.abs

enum class UiRelativeUnit { SECOND, MINUTE, HOUR, DAY, WEEK, MONTH, YEAR }

fun OrbitL10n.formatDate(date: Date, timeZone: TimeZone = TimeZone.getDefault()): String =
    DateFormat.getDateInstance(DateFormat.MEDIUM, Locale.forLanguageTag(language.tag)).apply {
        this.timeZone = timeZone
    }.format(date)

fun OrbitL10n.formatTime(date: Date, timeZone: TimeZone = TimeZone.getDefault()): String =
    DateFormat.getTimeInstance(DateFormat.SHORT, Locale.forLanguageTag(language.tag)).apply {
        this.timeZone = timeZone
    }.format(date)

/** `Dec 2`, with the year when it is not [today]'s, in the interface's language. */
fun OrbitL10n.formatDay(date: LocalDate, today: LocalDate): String {
    val thisYear = date.year == today.year
    val ui = Locale.forLanguageTag(language.tag)
    if (language == UiLanguage.EN) return DateTimeFormatter.ofPattern(if (thisYear) "MMM d" else "MMM d, yyyy", ui).format(date)
    val pattern = DateTimeFormatterBuilder.getLocalizedDateTimePattern(FormatStyle.MEDIUM, null, IsoChronology.INSTANCE, ui)
    return DateTimeFormatter.ofPattern(if (thisYear) pattern.replace(Regex("y+[^Md]*"), "").trim() else pattern, ui).format(date)
}

fun OrbitL10n.formatRelativeTime(value: Int, unit: UiRelativeUnit): String {
    val suffix = if (value < 0) "Ago" else "FromNow"
    return t("common." + unit.name.lowercase(Locale.ROOT) + suffix, mapOf("count" to abs(value.toLong())))
}

fun OrbitL10n.formatNumber(value: Number): String =
    NumberFormat.getNumberInstance(Locale.forLanguageTag(language.tag)).format(value)
