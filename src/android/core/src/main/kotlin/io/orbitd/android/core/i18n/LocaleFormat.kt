package io.orbitd.android.core.i18n

import java.text.DateFormat
import java.text.NumberFormat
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

fun OrbitL10n.formatRelativeTime(value: Int, unit: UiRelativeUnit): String {
    val suffix = if (value < 0) "Ago" else "FromNow"
    return t("common." + unit.name.lowercase(Locale.ROOT) + suffix, mapOf("count" to abs(value.toLong())))
}

fun OrbitL10n.formatNumber(value: Number): String =
    NumberFormat.getNumberInstance(Locale.forLanguageTag(language.tag)).format(value)
