package io.orbitd.android.core.schedule

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.schedule.ScheduleCopy as C
import io.orbitd.android.core.teams.TeamAccounts
import java.time.Duration
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.ZoneOffset
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

/**
 * The rules that turn the schedule doors' shapes into what the client draws: the timeline's groups, a row's circle, a
 * rule in words, the Costs line, an envelope card's Now / Asked, who made a change, and the Waiting on you cards. A
 * port of OrbitKit's App/ScheduleDisplay.swift, function for function, which mirrors `src/shared/src/schedule.ts`
 * (the web's rules); the contract's `boardPhrases` hold all three to the boards' words (ScheduleCopyParityTest).
 *
 * Every function that words something takes a trailing [OrbitL10n]: a composable passes `LocalOrbitL10n.current`; left
 * out, the words are English, the server's own.
 */
object ScheduleDisplay {
    internal val EN = OrbitL10n(UiLanguage.EN)

    val weekdayOrder: List<String> = listOf("MON", "TUE", "WED", "THU", "FRI", "SAT", "SUN")

    /** Fill `{name}` placeholders; a placeholder with no value is left as it is, so a missing value shows. */
    fun fill(template: String, values: Map<String, String>): String {
        val out = StringBuilder()
        var rest = template
        while (true) {
            val open = rest.indexOf('{')
            if (open < 0) break
            out.append(rest, 0, open)
            val close = rest.indexOf('}', open + 1)
            if (close < 0) {
                out.append(rest, open, rest.length)
                return out.toString()
            }
            val key = rest.substring(open + 1, close)
            val isWord = key.isNotEmpty() && key.all { it.isLetterOrDigit() || it == '_' }
            val value = if (isWord) values[key] else null
            if (value != null) out.append(value) else out.append(rest, open, close + 1)
            rest = rest.substring(close + 1)
        }
        out.append(rest)
        return out.toString()
    }

    internal fun capitalize(text: String): String = if (text.isEmpty()) text else text[0].uppercase() + text.substring(1)
    internal fun lowerFirst(text: String): String = if (text.isEmpty()) text else text[0].lowercase() + text.substring(1)

    // Time, in the viewer's zone

    /** One instant read on a zone's calendar. [dayNumber] is days since 1970-01-01 of the local date. */
    data class LocalParts(val dayNumber: Int, val month: Int, val day: Int, val weekday: String, val time: String)

    /** An ISO instant ("2025-11-14T04:19:00.000Z", or with an offset); null when it is not one. */
    fun parse(iso: String): Instant? = runCatching { Instant.parse(iso) }.getOrNull()
        ?: runCatching { OffsetDateTime.parse(iso).toInstant() }.getOrNull()

    private fun zone(timezone: String): ZoneId = runCatching { ZoneId.of(timezone) }.getOrDefault(ZoneOffset.UTC)

    fun localParts(at: Instant, timezone: String): LocalParts {
        val local = at.atZone(zone(timezone))
        return LocalParts(local.toLocalDate().toEpochDay().toInt(), local.monthValue, local.dayOfMonth,
            weekdayOrder[local.dayOfWeek.value - 1], String.format(java.util.Locale.ROOT, "%02d:%02d", local.hour, local.minute))
    }

    /** A closed-set member's word: its key worded, else the member itself for one this build does not know. */
    internal fun word(table: Map<String, String>, member: String, l10n: OrbitL10n): String = table[member]?.let { l10n.t(it) } ?: member

    private fun monthDayText(p: LocalParts, l10n: OrbitL10n): String =
        l10n.t(C.Dates.day, mapOf("month" to l10n.t(C.months[p.month - 1]), "day" to p.day.toString()))

    /** "Today" as a sentence says it inside a line ("today"), and "Tomorrow"; any other text as it is. */
    internal fun lowerDay(text: String, l10n: OrbitL10n = EN): String {
        for ((day, lower) in listOf(C.Dates.today to C.Dates.todayLower, C.Dates.tomorrow to C.Dates.tomorrowLower)) {
            val word = l10n.t(day)
            if (text.startsWith(word)) return l10n.t(lower) + text.substring(word.length)
        }
        return text
    }

    /** "Nov 14". */
    fun dateText(at: Instant, timezone: String, l10n: OrbitL10n = EN): String = monthDayText(localParts(at, timezone), l10n)

    /** "Fri, Nov 14". */
    fun dayWithWeekdayText(at: Instant, timezone: String, l10n: OrbitL10n = EN): String {
        val p = localParts(at, timezone)
        return l10n.t(C.Dates.dayWithWeekday, mapOf("weekday" to word(C.weekdaysShort, p.weekday, l10n),
            "month" to l10n.t(C.months[p.month - 1]), "day" to p.day.toString()))
    }

    /** "Today", "Tomorrow", "Monday" within the coming week, else "Nov 24". */
    fun dayText(at: Instant, now: Instant, timezone: String, l10n: OrbitL10n = EN): String {
        val p = localParts(at, timezone)
        val offset = p.dayNumber - localParts(now, timezone).dayNumber
        if (offset == 0) return l10n.t(C.Dates.today)
        if (offset == 1) return l10n.t(C.Dates.tomorrow)
        if (offset in 2..6) return word(C.weekdays, p.weekday, l10n)
        return monthDayText(p, l10n)
    }

    /** "Today 02:00", "Tomorrow 09:00", "Monday 09:00", "Nov 24 09:00". */
    fun whenText(at: Instant, now: Instant, timezone: String, l10n: OrbitL10n = EN): String =
        l10n.t(C.Dates.at, mapOf("day" to dayText(at, now, timezone, l10n), "time" to localParts(at, timezone).time))

    /** A slot that has passed, inside a sentence: "Monday 09:00" within the last week, else "Nov 10, 09:00". */
    fun pastWhenText(at: Instant, now: Instant, timezone: String, l10n: OrbitL10n = EN): String {
        val p = localParts(at, timezone)
        val back = localParts(now, timezone).dayNumber - p.dayNumber
        if (back in 0..6) return l10n.t(C.Dates.at, mapOf("day" to word(C.weekdays, p.weekday, l10n), "time" to p.time))
        return l10n.t(C.Dates.dateAt, mapOf("date" to monthDayText(p, l10n), "time" to p.time))
    }

    /** "First run tomorrow" / "First run Monday". */
    fun firstRunText(at: Instant, now: Instant, timezone: String, inline: Boolean = false, l10n: OrbitL10n = EN): String {
        val lowered = lowerDay(dayText(at, now, timezone, l10n), l10n)
        return l10n.t(if (inline) C.CreateCard.firstRunInline else C.CreateCard.firstRun, mapOf("day" to lowered))
    }

    // Rules and costs

    enum class RuleForm { short, long }

    /** "Daily 10:00", "Mondays 10:00", "Weekdays at 09:00", "Mon, Thu 10:00", "Once" (short);
     * "Every day at 02:00", "Every Monday at 09:00", "Weekdays at 09:00", "Every Mon, Thu at 10:00" (long). */
    fun ruleText(rule: ScheduleRule, form: RuleForm = RuleForm.short, l10n: OrbitL10n = EN): String {
        val short = form == RuleForm.short
        val daily = if (short) C.Rules.shortDaily else C.Rules.longDaily
        return when (rule) {
            // "Raw used above 90%" (short), "When raw used above 90%" (long): shared SCHEDULE_CONDITION_COPY.rules.
            is ScheduleRule.When -> if (short) l10n.t(ScheduleConditionCopy.rulesShort, mapOf("condition" to rule.condition.text))
                else l10n.t(ScheduleConditionCopy.rulesLong, mapOf("condition" to lowerFirst(rule.condition.text)))
            is ScheduleRule.Once -> l10n.t(if (short) C.Rules.shortOnce else C.Rules.longOnce)
            is ScheduleRule.Daily -> l10n.t(daily, mapOf("time" to rule.time))
            is ScheduleRule.Every -> everyRuleText(rule, l10n)
            is ScheduleRule.Weekly -> {
                val time = rule.time
                val days = weekdayOrder.filter { it in rule.weekdays }
                when {
                    days.size == 7 -> l10n.t(daily, mapOf("time" to time))
                    days.size == 5 && days.containsAll(listOf("MON", "TUE", "WED", "THU", "FRI")) ->
                        l10n.t(if (short) C.Rules.shortWeekdays else C.Rules.longWeekdays, mapOf("time" to time))
                    days.size == 1 -> days[0].let { d ->
                        if (short) l10n.t(C.Rules.shortWeekday, mapOf("weekdays" to word(C.weekdaysPlural, d, l10n), "time" to time))
                        else l10n.t(C.Rules.longWeekday, mapOf("weekday" to word(C.weekdays, d, l10n), "time" to time))
                    }
                    else -> l10n.t(if (short) C.Rules.shortDays else C.Rules.longDays,
                        mapOf("days" to daysText(days, l10n), "time" to time))
                }
            }
        }
    }

    private fun daysText(days: List<String>, l10n: OrbitL10n): String =
        days.joinToString(l10n.t(C.Rules.daysSeparator)) { word(C.weekdaysShort, it, l10n) }

    /** An EVERY rule's sentence, the same in both forms: "Every 30 min, 09:00–18:00, Mon–Fri", "Every hour". */
    internal fun everyRuleText(rule: ScheduleRule.Every, l10n: OrbitL10n = EN): String {
        val e = C.Every
        val interval = when {
            rule.minutes < 60 -> l10n.t(e.minutes, mapOf("count" to rule.minutes.toString()))
            rule.minutes == 60 -> l10n.t(e.hour)
            else -> l10n.t(e.hours, mapOf("count" to (rule.minutes / 60).toString()))
        }
        val text = when {
            rule.until != null -> l10n.t(e.window, mapOf("interval" to interval, "time" to rule.time, "until" to rule.until))
            rule.time == "00:00" -> interval
            else -> l10n.t(e.from, mapOf("interval" to interval, "time" to rule.time))
        }
        val days = weekdayOrder.filter { it in rule.weekdays }
        if (days.size == 7) return text
        val named = when {
            days.size == 5 && days.containsAll(listOf("MON", "TUE", "WED", "THU", "FRI")) -> l10n.t(e.workweek)
            days.size == 2 && days.containsAll(listOf("SAT", "SUN")) -> l10n.t(e.weekend)
            else -> daysText(days, l10n)
        }
        return l10n.t(e.days, mapOf("rule" to text, "days" to named))
    }

    /** A schedule's planned end as one line: "until 18:00 today", "until Nov 25", "3 runs left", or both; null without an end. */
    fun endText(schedule: ScheduleView, now: Instant, timezone: String, l10n: OrbitL10n = EN): String? {
        val e = C.End
        val parts = mutableListOf<String>()
        schedule.endAt?.let(::parse)?.let { at ->
            val time = localParts(at, timezone).time
            val offset = localParts(at, timezone).dayNumber - localParts(now, timezone).dayNumber
            val whenText = when (offset) {
                0 -> l10n.t(e.today, mapOf("time" to time))
                1 -> l10n.t(e.tomorrow, mapOf("time" to time))
                else -> dateText(at, timezone, l10n)
            }
            parts += l10n.t(e.until, mapOf("when" to whenText))
        }
        schedule.maxRuns?.let { parts += l10n.t(e.runsLeft, mapOf("count" to (schedule.runsLeft ?: it))) }
        return parts.takeIf { it.isNotEmpty() }?.joinToString(C.separator)
    }

    /** "16 slots missed, 01:00–08:30": consecutive MISSED runs of one schedule as one line. */
    fun missedText(runs: List<ScheduleRunView>, timezone: String, l10n: OrbitL10n = EN): String {
        val times = runs.mapNotNull { parse(it.plannedAt) }.sorted()
        val count = runs.size.toString()
        val first = times.firstOrNull() ?: return l10n.t(C.End.missed, mapOf("count" to count, "from" to "", "to" to ""))
        val last = times.last()
        val a = localParts(first, timezone)
        val b = localParts(last, timezone)
        if (a.month == b.month && a.day == b.day) {
            return l10n.t(C.End.missed, mapOf("count" to count, "from" to a.time, "to" to b.time))
        }
        return l10n.t(C.End.missedDated, mapOf("count" to count, "fromDate" to dateText(first, timezone, l10n), "from" to a.time,
            "toDate" to dateText(last, timezone, l10n), "to" to b.time))
    }

    /** Whether a row shows the repeat mark before its rule: a one-off does not. */
    fun ruleRepeats(rule: ScheduleRule): Boolean = rule !is ScheduleRule.Once

    /** "7 runs a week", "1 run a week". */
    fun runsPerWeekText(runsPerWeek: Int, l10n: OrbitL10n = EN): String = l10n.t(C.Costs.runs, mapOf("count" to runsPerWeek))

    /** The Costs line, "Up to 7 runs a week", with the part the card sets in bold. */
    data class CostsParts(val text: String, val before: String, val emphasis: String, val after: String)

    fun costsParts(runsPerWeek: Int, l10n: OrbitL10n = EN): CostsParts {
        val emphasis = runsPerWeekText(runsPerWeek, l10n)
        val text = l10n.t(C.Costs.upTo, mapOf("runs" to emphasis))
        val at = text.indexOf(emphasis)
        if (at < 0) return CostsParts(text, text, "", "")
        return CostsParts(text, text.substring(0, at), emphasis, text.substring(at + emphasis.length))
    }

    fun costsText(runsPerWeek: Int, l10n: OrbitL10n = EN): String = costsParts(runsPerWeek, l10n).text

    /** "up to 7 runs a week", inside a line. */
    private fun runsOnlyText(runsPerWeek: Int, l10n: OrbitL10n): String =
        l10n.t(C.Costs.runsOnly, mapOf("runs" to runsPerWeekText(runsPerWeek, l10n)))

    /** "Allowed: up to 7 runs a week", under This month. */
    fun allowedText(runsPerWeek: Int, l10n: OrbitL10n = EN): String =
        l10n.t(C.Costs.allowed, mapOf("costs" to runsOnlyText(runsPerWeek, l10n)))

    /** "14 runs · 41 min". */
    fun usageText(runs: Int, minutes: Int, l10n: OrbitL10n = EN): String =
        l10n.t(C.Inspector.usage, mapOf("runs" to runs, "minutes" to minutes.toString()))

    /** An access level's words, worded; a level this build does not know is its own label. */
    fun accessCopy(level: String, l10n: OrbitL10n = EN): ScheduleAccessCopy =
        C.access[level]?.let { ScheduleAccessCopy(l10n.t(it.label), l10n.t(it.detail), l10n.t(it.brief)) } ?: ScheduleAccessCopy(level, "", "")

    /** "Check only · reads and reports, edits nothing": the create card's May line. */
    fun mayText(level: String, l10n: OrbitL10n = EN): String = accessCopy(level, l10n).let { "${it.label}${C.separator}${it.detail}" }

    /** "Claude", "Codex": an engine id as the card names it. */
    fun engineName(engine: String): String = capitalize(engine)

    /** "apiserver · Codex agent". */
    fun runsInText(workspaceName: String, engine: String?, l10n: OrbitL10n = EN): String {
        if (engine.isNullOrEmpty()) return workspaceName
        return l10n.t(C.CreateCard.runsInEngine, mapOf("workspace" to workspaceName, "engine" to engineName(engine)))
    }

    /** The create card's last line (S5 `scheduleCreateNotice`); with no word for what the task finds, the plain notice. */
    fun createNotice(findings: String?, l10n: OrbitL10n = EN): String {
        val what = findings?.trim().orEmpty()
        return if (what.isEmpty()) l10n.t(C.CreateCard.notice) else l10n.t(C.CreateCard.noticeAbout, mapOf("findings" to what))
    }

    /** The create card's When: "Daily 10:00 · Asia/Shanghai · first run tomorrow", with its parts. */
    data class CreateWhen(val text: String, val rule: String, val zone: String, val firstRun: String?)

    fun createWhen(`when`: ScheduleCardWhen, now: Instant, viewerTimezone: String, l10n: OrbitL10n = EN): CreateWhen {
        if (`when`.rule is ScheduleRule.When) {
            // A WHEN rule has no time, so no zone and no first run: its lines are `when.condition`.
            val rule = `when`.condition?.text ?: ruleText(`when`.rule, RuleForm.short, l10n)
            return CreateWhen(rule, rule, "", null)
        }
        val zone = `when`.timezone ?: l10n.t(C.CreateCard.zoneFromDevice)
        val rule = ruleText(`when`.rule, RuleForm.short, l10n)
        val at = `when`.firstRunAt?.let(::parse)
        val tz = `when`.timezone ?: viewerTimezone
        val firstRun = at?.let { firstRunText(it, now, tz, l10n = l10n) }
        val inline = at?.let { firstRunText(it, now, tz, inline = true, l10n = l10n) }
        return CreateWhen(listOfNotNull(rule, zone, inline).joinToString(C.separator), rule, zone, firstRun)
    }

    // The server's own lines, in the reader's language (shared `scheduleWhenWords` …): a card, an opening and a run carry
    // some lines the server wrote in English. Another language reads each back into what it was written from and words it
    // again; a line that does not read back (another build's wording, a person's own words) is drawn as it came.

    /** The rule an English long-form rule text says ("Every Monday at 09:00"), or null when it does not read back exactly. */
    internal fun ruleOfText(text: String): ScheduleRule? {
        fun daysOf(words: String): List<String>? {
            if (words == EN.t(C.Every.workweek)) return listOf("MON", "TUE", "WED", "THU", "FRI")
            if (words == EN.t(C.Every.weekend)) return listOf("SAT", "SUN")
            val days = words.split(", ").map { w -> weekdayOrder.firstOrNull { d -> w == EN.t(C.weekdays.getValue(d)) || w == EN.t(C.weekdaysShort.getValue(d)) } }
            return if (days.all { it != null }) days.filterNotNull() else null
        }
        fun read(): ScheduleRule? {
            if (text == EN.t(C.Rules.longOnce)) return ScheduleRule.Once("")
            Regex("""^(?:Every (.+)|(Weekdays)) at (\d\d:\d\d)$""").find(text)?.let { m ->
                val (named, weekdays, time) = m.destructured
                if (named == "day") return ScheduleRule.Daily(time)
                val days = if (weekdays.isNotEmpty()) listOf("MON", "TUE", "WED", "THU", "FRI") else daysOf(named) ?: return null
                return ScheduleRule.Weekly(time, days)
            }
            val m = Regex("""^Every (?:(\d+) (min|hours)|hour)(?:, (\d\d:\d\d)–(\d\d:\d\d)| from (\d\d:\d\d))?(?:, (\D+))?$""")
                .find(text) ?: return null
            val g = m.groupValues
            val days = if (g[6].isNotEmpty()) daysOf(g[6]) ?: return null else weekdayOrder
            val minutes = if (g[1].isNotEmpty()) g[1].toInt() * (if (g[2] == "hours") 60 else 1) else 60
            return ScheduleRule.Every(minutes, g[3].ifEmpty { g[5].ifEmpty { "00:00" } }, days, g[4].ifEmpty { null })
        }
        val rule = read() ?: return null
        return rule.takeIf { ruleText(it, RuleForm.long) == text }
    }

    /** An opening's When: "Every day at 09:00 · Asia/Shanghai", or a condition's "When raw used above 90%". */
    fun whenWords(`when`: String, l10n: OrbitL10n = EN): String {
        val parts = `when`.split(C.separator)
        ruleOfText(parts.first())?.let { return (listOf(ruleText(it, RuleForm.long, l10n)) + parts.drop(1)).joinToString(C.separator) }
        val condition = Regex("""^When ([\s\S]+)$""").find(`when`)?.groupValues?.get(1)
        return condition?.let { l10n.t(ScheduleConditionCopy.rulesLong, mapOf("condition" to it)) } ?: `when`
    }

    /** An opening's Runs in: "apiserver · Codex agent". */
    fun runsInWords(runsIn: String, l10n: OrbitL10n = EN): String {
        val m = Regex("""^([\s\S]+) · (\S+) agent$""").find(runsIn)
        val name = m?.groupValues?.get(1) ?: runsIn
        val engine = m?.groupValues?.get(2)
        val deleted = SchedulePageChatCopy.deletedWorkspace
        return runsInText(if (name == EN.t(deleted)) l10n.t(deleted) else name, engine, l10n)
    }

    /** An opening's May: "Check only · reads and reports, edits nothing". */
    fun mayWords(may: String, l10n: OrbitL10n = EN): String =
        C.access.keys.firstOrNull { mayText(it) == may }?.let { mayText(it, l10n) } ?: may

    /** An opening's Costs: "Up to 7 runs a week". */
    fun costsWords(costs: String, l10n: OrbitL10n = EN): String =
        Regex("""^Up to (\d+) runs? a week$""").find(costs)?.groupValues?.get(1)?.let { costsText(it.toInt(), l10n) } ?: costs

    /** A create card's notice: "You'll hear about new versions and failures only." */
    fun noticeWords(notice: String, l10n: OrbitL10n = EN): String {
        if (notice == createNotice(null)) return createNotice(null, l10n)
        val findings = Regex("""^You'll hear about new ([\s\S]+) and failures only\.$""").find(notice)?.groupValues?.get(1)
        return findings?.let { createNotice(it, l10n) } ?: notice
    }

    /** A run's reasonText: one of the shared sentences (`runReasonTexts`), in the reader's language. */
    fun reasonWords(reasonText: String, l10n: OrbitL10n = EN): String =
        C.runReasonTexts.values.firstOrNull { EN.t(it) == reasonText }?.let { l10n.t(it) } ?: reasonText

    // Circles

    /** A row's circle (board 1/2 ①): `open` is to come, `running` turns, `done` a grey tick, `new` a green tick,
     * `failed` red, `held` amber, `draft` dashed, `paused` faint, `muted` a run that never did the work. */
    enum class Circle { open, running, done, new, failed, held, draft, paused, muted;
        val rawValue: String get() = name
    }
    enum class Mark { check, alert, clock }
    enum class TagTone { new, fail, held, mute }

    data class Tag(val tone: TagTone, val text: String)
    /** [gauge]: a condition's row (condition-triggers board ④ ③), a gauge in place of the circle, in the circle's tone. */
    data class CircleView(val circle: Circle, val mark: Mark? = null, val tag: Tag? = null, val gauge: Boolean = false)

    /**
     * A run's circle. A run that passed or changed is a green tick (docs/mocks/schedule-last-run D7); a CHANGED one is tagged New
     * when its finding was new, else Known. A queued run waiting [behind] one under way is tagged Waiting.
     */
    fun runCircle(state: String, newFinding: Boolean = false, behind: Boolean = false, l10n: OrbitL10n = EN): CircleView {
        val label = word(C.runStates, state, l10n)
        return when (state) {
            "QUEUED" -> CircleView(Circle.open, Mark.clock, if (behind) Tag(TagTone.mute, l10n.t(C.Tags.waiting)) else null)
            "RUNNING" -> CircleView(Circle.running)
            "AWAITING_APPROVAL" -> CircleView(Circle.held, Mark.alert, Tag(TagTone.held, label))
            "NO_CHANGE" -> CircleView(Circle.new, Mark.check, Tag(TagTone.new, label))
            "CHANGED" -> if (newFinding) CircleView(Circle.new, Mark.check, Tag(TagTone.new, l10n.t(C.Tags.new)))
                else CircleView(Circle.new, Mark.check, Tag(TagTone.mute, l10n.t(C.Tags.known)))
            "FAILED" -> CircleView(Circle.failed, Mark.alert, Tag(TagTone.fail, l10n.t(C.Tags.failed)))
            "HELD" -> CircleView(Circle.held, Mark.alert, Tag(TagTone.held, l10n.t(C.Tags.held)))
            else -> CircleView(Circle.muted, Mark.check, Tag(TagTone.mute, label))
        }
    }

    /** A schedule's circle on its next occurrence, or in Paused. A failing one whose next run is under way: [rowCircle]. */
    fun scheduleCircle(state: String, consecutiveFailures: Int, draft: Boolean = false, l10n: OrbitL10n = EN): CircleView {
        if (draft) return CircleView(Circle.draft)
        return when (state) {
            "PAUSED" -> CircleView(Circle.paused)
            "HELD" -> CircleView(Circle.held, Mark.alert, Tag(TagTone.held, l10n.t(C.Tags.held)))
            "ENDED" -> CircleView(Circle.muted)
            else -> if (consecutiveFailures > 0) {
                val text = if (consecutiveFailures > 1) l10n.t(C.Tags.failedInARow, mapOf("count" to consecutiveFailures.toString()))
                    else l10n.t(C.Tags.failed)
                CircleView(Circle.failed, Mark.alert, Tag(TagTone.fail, text))
            } else CircleView(Circle.open)
        }
    }

    fun scheduleCircle(schedule: ScheduleView, draft: Boolean = false, l10n: OrbitL10n = EN): CircleView {
        if (schedule.state == "ACTIVE" && schedule.consecutiveFailures == 0 && schedule.condition?.cantRead == true) {
            return ConditionDisplay.circle(cantRead = true, l10n = l10n)
        }
        val view = scheduleCircle(schedule.state, schedule.consecutiveFailures, draft, l10n)
        // A WHEN schedule keeps its gauge in every group (condition-triggers board ④ ③).
        return if (schedule.rule is ScheduleRule.When) view.copy(gauge = true) else view
    }

    /** Whether one of [runs] (the list's timeline runs) is a run of [schedule] under way: queued, running or waiting for an approval. */
    fun runUnderWay(schedule: ScheduleView, runs: List<ScheduleRunView>): Boolean =
        runs.any { it.scheduleId == schedule.id && it.state in inProgress }

    /** Failing or held, by state alone (§9.2). Whether a run is under way needs the schedule: [needsYou] with its runs. */
    fun needsYou(state: String, consecutiveFailures: Int): Boolean = state == "HELD" || (state == "ACTIVE" && consecutiveFailures > 0)

    /**
     * Needs you: held, failing with no run of it under way (§9.2), or a WHEN rule whose condition cannot be read
     * (condition-triggers §9) — the count beside Scheduled in the drawer. A failing schedule whose next run is already under way
     * (Run now, owner 2026-11-19) waits for that run: a failure keeps consecutiveFailures above zero and puts it back, a run that
     * did not fail has the server reset it.
     */
    fun needsYou(schedule: ScheduleView, runs: List<ScheduleRunView> = emptyList()): Boolean {
        if (schedule.state == "HELD") return true
        if (schedule.state != "ACTIVE") return false
        return schedule.condition?.cantRead == true || (schedule.consecutiveFailures > 0 && !runUnderWay(schedule, runs))
    }

    /**
     * Whether a scheduled run is running now (web `scheduleRunning`): Scheduled's running mark in the drawer, as a workspace's
     * row wears one. A queued run waits for a slot and an AWAITING_APPROVAL one waits on you: neither.
     */
    fun running(runs: List<ScheduleRunView>): Boolean = runs.any { it.state == "RUNNING" }

    /** The drawer's number: how many schedules, and tasks waiting on a condition, need you; nothing at zero. */
    fun needsYouCount(schedules: List<ScheduleView>, waitingTasks: List<ScheduleWaitingTask> = emptyList(),
                      runs: List<ScheduleRunView> = emptyList()): Int =
        schedules.count { needsYou(it, runs) } + waitingTasks.count { it.condition.cantRead }

    /** A schedule's row circle on the page: its Failed tag stays off while a run of it is under way (owner 2026-11-19). */
    fun rowCircle(schedule: ScheduleView, runs: List<ScheduleRunView>, l10n: OrbitL10n = EN): CircleView =
        if (schedule.state == "ACTIVE" && schedule.consecutiveFailures > 0 && runUnderWay(schedule, runs)) {
            scheduleCircle(schedule.copy(consecutiveFailures = 0), l10n = l10n)
        } else scheduleCircle(schedule, l10n = l10n)

    // A row's second line

    /** Why a run failed, as a clause: the server's reasonText (S2d) when it has one. */
    fun failureClause(failureReason: String?, reasonText: String?, l10n: OrbitL10n = EN): String? {
        if (!reasonText.isNullOrEmpty()) return reasonWords(reasonText, l10n)
        return failureReason?.let { C.failureReasons[it] }?.let { l10n.t(it) }
    }

    /** Why a schedule is held, as a clause: 'the agent "auditor" is disabled'; without the name it needs, "its agent is disabled".
     * The clause and the until come back worded. */
    fun heldClause(reason: String?, agent: String? = null, workspace: String? = null, l10n: OrbitL10n = EN): ScheduleHeldCopy? {
        val entry = reason?.let { C.heldReasons[it] } ?: return null
        val named = if (entry.inWorkspace != null) agent else workspace
        val clause = if (entry.unnamed != null && named.isNullOrEmpty()) l10n.t(entry.unnamed)
            else l10n.t(entry.clause, mapOf("agent" to (agent ?: ""), "workspace" to (workspace ?: ""), "arrow" to ">"))
        return ScheduleHeldCopy(clause, l10n.t(entry.until))
    }

    /** A schedule row's second line: "Every day at 02:00 · apiserver · Check only". A held schedule says why in place of
     * the access, a paused one when it paused; a running one adds how long, a draft that it waits. */
    fun rowLine(rule: ScheduleRule, workspaceName: String?, accessLevel: String, state: String, heldReason: String?,
                agentName: String? = null, pausedAt: Instant? = null, timezone: String? = null, runningMinutes: Int? = null,
                draft: Boolean = false, l10n: OrbitL10n = EN): String {
        val parts = mutableListOf(ruleText(rule, RuleForm.long, l10n))
        if (!workspaceName.isNullOrEmpty()) parts += workspaceName
        if (state == "HELD") parts += heldClause(heldReason, agentName, l10n = l10n)?.clause ?: accessCopy(accessLevel, l10n).label
        else if (state == "PAUSED" && pausedAt != null && timezone != null) parts += l10n.t(C.Row.pausedOn, mapOf("date" to dateText(pausedAt, timezone, l10n)))
        else parts += accessCopy(accessLevel, l10n).label
        if (runningMinutes != null) parts += l10n.t(C.Row.runningFor, mapOf("minutes" to runningMinutes.toString()))
        if (draft) parts += l10n.t(C.Row.draft)
        return parts.joinToString(C.separator)
    }

    /** A schedule row's second line on a phone (iOS board 01 ②), one line — the shared `schedulePhoneRowLine`. */
    fun phoneRowLine(rule: ScheduleRule, workspaceName: String?, accessLevel: String, state: String, heldReason: String?,
                     pausedAt: Instant? = null, timezone: String? = null, runningMinutes: Int? = null, draft: Boolean = false,
                     l10n: OrbitL10n = EN): String {
        val parts = mutableListOf(ruleText(rule, RuleForm.short, l10n))
        if (state == "HELD") {
            parts += l10n.t(heldReason?.let { C.heldShort[it] } ?: C.Tags.held)
        } else {
            if (!workspaceName.isNullOrEmpty()) parts += workspaceName
            if (accessLevel != "CHECK_ONLY") parts += accessCopy(accessLevel, l10n).label
            if (state == "PAUSED" && pausedAt != null && timezone != null) parts += l10n.t(C.Row.pausedOn, mapOf("date" to dateText(pausedAt, timezone, l10n)))
        }
        if (runningMinutes != null) parts += l10n.t(C.Row.runningShort, mapOf("minutes" to runningMinutes.toString()))
        if (draft) parts += l10n.t(C.Row.draftShort)
        return parts.joinToString(C.separator)
    }

    /** A past run's second line: "Ended without a report", "2.1.310 is out · you were notified". */
    fun runLine(state: String, summary: String?, failureReason: String?, reasonText: String?, notified: Boolean = false,
                l10n: OrbitL10n = EN): String {
        if (state == "FAILED" || state == "MISSED" || state == "HELD") {
            // A reported failure says what the run reported, as its Waiting card and push do (W3).
            val clause = reportedFailureClause(failureReason, reasonText, summary, l10n) ?: failureClause(failureReason, reasonText, l10n)
            return clause?.let(::capitalize) ?: word(C.runStates, state, l10n)
        }
        val parts = mutableListOf(summary ?: word(C.runStates, state, l10n))
        if (state == "CHANGED" || state == "NO_CHANGE") parts += l10n.t(if (notified) C.Row.notified else C.Row.notNotified)
        return parts.joinToString(C.separator)
    }

    /**
     * A run's row on the timeline, second line (the shared `scheduleRunRowLine`, docs/mocks/schedule-run-now-covers-slot): a run
     * under way reads as its schedule's row ([rowLine], [phoneRowLine] on a [phone]) with how long it has run, except a Run now,
     * which says what it is: "Run now, in place of 10:00 · orbit-ws02 · running for 3 min" when it covers a slot, "Extra run · …"
     * otherwise. A scheduled run waiting behind another ([ahead]) says so: "… · waiting for the 08:30 run to end". An ended run
     * reads [runLine], and a covering run that ended well names the slot it ran in place of first.
     */
    fun runRowLine(schedule: ScheduleView, run: ScheduleRunView, timezone: String, agentName: String? = null,
                   runningMinutes: Int? = null, ahead: ScheduleRunView? = null, notified: Boolean = false,
                   phone: Boolean = false, l10n: OrbitL10n = EN): String {
        val slot = run.coversSlotAt?.let(::parse)?.let { localParts(it, timezone).time }
        if (run.state !in inProgress) {
            val line = runLine(run.state, run.summary, run.failureReason, run.reasonText, notified, l10n)
            val ranEarly = run.state == "NO_CHANGE" || run.state == "CHANGED"
            return if (slot != null && ranEarly) listOf(l10n.t(C.Row.ranEarly, mapOf("time" to slot)), line).joinToString(C.separator) else line
        }
        if (run.trigger == "MANUAL") {
            val parts = mutableListOf(if (slot != null) l10n.t(if (phone) C.Row.inPlaceOfShort else C.Row.inPlaceOf, mapOf("time" to slot))
                else l10n.t(C.Row.extraRun))
            val workspace = schedule.workspaceName
            if (!phone && !workspace.isNullOrEmpty()) parts += workspace
            if (runningMinutes != null) {
                parts += l10n.t(if (phone) C.Row.runningShort else C.Row.runningFor, mapOf("minutes" to runningMinutes.toString()))
            }
            return parts.joinToString(C.separator)
        }
        val line = if (phone) {
            phoneRowLine(schedule.rule, schedule.workspaceName, schedule.accessLevel, schedule.state, schedule.heldReason,
                runningMinutes = runningMinutes, l10n = l10n)
        } else {
            rowLine(schedule.rule, schedule.workspaceName, schedule.accessLevel, schedule.state, schedule.heldReason,
                agentName = agentName, runningMinutes = runningMinutes, l10n = l10n)
        }
        if (run.state != "QUEUED" || ahead == null) return line
        val time = parse(ahead.plannedAt)?.let { localParts(it, timezone).time } ?: return line
        return listOf(line, l10n.t(C.Row.waitingBehind, mapOf("time" to time))).joinToString(C.separator)
    }

    /** A schedule row's last-run line (docs/mocks/schedule-last-run ②), the shared `ScheduleLastRunLine`. */
    data class LastRunLine(
        val tone: TagTone,
        /** "Last run yesterday 10:00"; on a phone "Yesterday 10:00". */
        val `when`: String,
        /** The result, set in the tone: "Passed", "Changed", "Failed", "Missed". */
        val state: String,
        /** Why or what: the failure's clause, else the run's summary. */
        val detail: String?,
    ) {
        val text: String get() = listOfNotNull(`when`, state, detail).joinToString(C.separator)
    }

    private val lastRunTones = mapOf(
        "QUEUED" to TagTone.mute, "RUNNING" to TagTone.mute, "AWAITING_APPROVAL" to TagTone.held, "NO_CHANGE" to TagTone.new,
        "CHANGED" to TagTone.new, "FAILED" to TagTone.fail, "MISSED" to TagTone.held, "HELD" to TagTone.held,
        "SKIPPED" to TagTone.mute, "CANCELLED" to TagTone.mute,
    )

    /**
     * How a schedule's last ended run went, for its row (the shared `scheduleLastRunLine`): null when it never ran (D3), or when that
     * run was planned today, since Today lists it as a row of its own (D6). A run of the last week is named by its weekday
     * ("Monday 09:00"), an older one by its date ("Nov 30 09:00").
     */
    fun lastRunLine(schedule: ScheduleView, now: Instant, timezone: String, phone: Boolean = false, l10n: OrbitL10n = EN): LastRunLine? {
        val run = schedule.lastRun ?: return null
        val planned = parse(run.plannedAt) ?: return null
        val at = localParts(planned, timezone)
        val back = localParts(now, timezone).dayNumber - at.dayNumber
        if (back <= 0) return null
        val day = when {
            back == 1 -> l10n.t(if (phone) C.Dates.yesterday else C.Dates.yesterdayLower)
            back < 7 -> word(C.weekdays, at.weekday, l10n)
            else -> monthDayText(at, l10n)
        }
        val dayAt = l10n.t(C.Dates.at, mapOf("day" to day, "time" to at.time))
        val whenText = if (phone) dayAt else l10n.t(C.Row.lastRun, mapOf("when" to dayAt))
        val failed = run.state == "FAILED" || run.state == "MISSED" || run.state == "HELD"
        val detail = if (failed) {
            (reportedFailureClause(run.failureReason, run.reasonText, run.summary, l10n) ?: failureClause(run.failureReason, run.reasonText, l10n))
                ?.let(::capitalize)
        } else {
            run.summary?.split(Regex("\\s+"))?.filter { it.isNotEmpty() }?.joinToString(" ")?.ifEmpty { null }
        }
        return LastRunLine(lastRunTones[run.state] ?: TagTone.mute, whenText, word(C.runStates, run.state, l10n), detail)
    }

    // The timeline

    enum class GroupKey(val rawValue: String) { condition("CONDITION"), today("TODAY"), tomorrow("TOMORROW"),
        day("DAY"), later("LATER"), paused("PAUSED") }

    sealed class TimelineItem {
        abstract val at: String?
        abstract val id: String

        data class Schedule(val schedule: ScheduleView, override val at: String?) : TimelineItem() {
            override val id: String get() = "schedule-${schedule.id}"
        }
        /** [ahead]: the run under way this queued one waits behind (docs/mocks/schedule-run-now-covers-slot ④). */
        data class Run(val schedule: ScheduleView, val run: ScheduleRunView, override val at: String,
                       val ahead: ScheduleRunView? = null) : TimelineItem() {
            override val id: String get() = "run-${run.id}"
        }
        /** Two or more consecutive MISSED runs of one schedule, as one line ([missedText]); [at] is the last one's slot. */
        data class Missed(val schedule: ScheduleView, val runs: List<ScheduleRunView>, override val at: String) : TimelineItem() {
            override val id: String get() = "missed-${runs.first().id}"
        }
        data class Draft(val card: ScheduleCard, override val at: String) : TimelineItem() {
            override val id: String get() = "draft-${card.id}"
        }
        /** A task that starts when its condition holds (condition-triggers board ④ ①). */
        data class Task(val task: ScheduleWaitingTask) : TimelineItem() {
            override val at: String? get() = null
            override val id: String get() = "task-${task.id}"
        }
    }

    data class TimelineGroup(
        val key: GroupKey,
        /** "Waiting for a condition", "Today", "Monday", "Later", "Paused". */
        val title: String,
        /** "Fri, Nov 14" under Today and Tomorrow, "Nov 17" under a day, the count under Waiting for a condition and Paused. */
        val subtitle: String?,
        val items: List<TimelineItem>,
        /** A day group's weekday ("MON"), which names it whatever the language; null for any other group. */
        val weekday: String? = null,
    ) {
        val id: String get() = if (key == GroupKey.day) "day-${weekday?.let { EN.t(C.weekdays.getValue(it)) } ?: title}" else key.rawValue
    }

    internal val inProgress = setOf("QUEUED", "RUNNING", "AWAITING_APPROVAL")

    /** A run that gave its place to another one or was called off: it did no work, so it has no row of its own. */
    internal val noRow = setOf("SKIPPED", "CANCELLED")

    /** A run the timeline shows, with [ahead], the started run it waits behind when it is a queued one ([timelineRuns]). */
    internal data class ShownRun(val run: ScheduleRunView, val ahead: ScheduleRunView? = null)

    /**
     * The runs the timeline shows (schedule.ts timelineRuns): one per schedule (owner 2026-12-04), its most recent. That is the one
     * under way when there is one, else the latest of today's ended runs; when that one is MISSED, the streak of MISSED runs it
     * ends, which [timeline] draws as one row. Skipped and cancelled runs are never shown. A queued run waiting behind a started
     * one is shown too, with that run as [ShownRun.ahead] (docs/mocks/schedule-run-now-covers-slot ④), unless the started one is a
     * Run now covering its slot (§8.4): that slot runs only if the Run now fails.
     */
    internal fun timelineRuns(runs: List<ScheduleRunView>, isToday: (ScheduleRunView) -> Boolean): List<ShownRun> =
        runs.filter { it.state !in noRow && (it.state in inProgress || isToday(it)) }.groupBy { it.scheduleId }.values.flatMap { group ->
            val list = group.sortedByDescending { parse(it.plannedAt) ?: Instant.EPOCH }
            val started = list.firstOrNull { it.state != "QUEUED" && it.state in inProgress }
            val queued = list.firstOrNull { it.state == "QUEUED" }
            when {
                started != null -> {
                    val covers = started.coversSlotAt?.let(::parse)
                    val covered = queued != null && covers != null && parse(queued.plannedAt) == covers
                    if (queued != null && !covered) listOf(ShownRun(started), ShownRun(queued, started)) else listOf(ShownRun(started))
                }
                queued != null -> listOf(ShownRun(queued))
                list.first().state != "MISSED" -> listOf(ShownRun(list.first()))
                else -> list.takeWhile { it.state == "MISSED" }.map { ShownRun(it) }
            }
        }

    /**
     * The Scheduled page's groups (§9.2), in the viewer's zone: Waiting for a condition (the WHEN schedules and the tasks waiting on
     * their startWhen, the ones that cannot be read first: a condition has no day, so it is a group of its own above Today,
     * condition-triggers §9), Today, Tomorrow, each day of the coming week by its name, Later, Paused (held before paused: a held
     * schedule has no next run to be placed on). A schedule appears on the day of its next run, a draft on the day of its first; a
     * run under way on its planned day, an ended one on today's when it was planned today (docs/mocks/schedule-last-run D4; earlier
     * ones are its schedule's [lastRunLine]); a schedule shows one run, its most recent, never a skipped or cancelled one
     * ([timelineRuns]). Ended schedules appear nowhere; empty groups are left out; a day is in time order.
     *
     * There is no Needs you group (owner 2026-11-19): the page lists the schedules, and a failing one is tagged on its own row on
     * the day of its next run ([rowCircle]); a failing WHEN schedule stays in Waiting for a condition.
     */
    fun timeline(schedules: List<ScheduleView>, runs: List<ScheduleRunView> = emptyList(), drafts: List<ScheduleCard> = emptyList(),
                 now: Instant, timezone: String,
                 waitingTasks: List<ScheduleWaitingTask> = emptyList(), l10n: OrbitL10n = EN): List<TimelineGroup> {
        val today = localParts(now, timezone).dayNumber
        val byId = schedules.associateBy { it.id }
        val days = mutableMapOf<Int, MutableList<Pair<Int, TimelineItem>>>()
        val later = mutableListOf<Pair<Int, TimelineItem>>()
        var order = 0
        fun place(item: TimelineItem, at: String) {
            val date = parse(at) ?: return
            val day = maxOf(localParts(date, timezone).dayNumber, today)
            order += 1
            if (day - today >= 7) later += order to item else days.getOrPut(day) { mutableListOf() } += order to item
        }
        val byTitle = Comparator<ScheduleView> { a, b -> String.CASE_INSENSITIVE_ORDER.compare(a.title, b.title) }
        val byTaskTitle = Comparator<ScheduleWaitingTask> { a, b -> String.CASE_INSENSITIVE_ORDER.compare(a.title, b.title) }
        val (whenCantRead, whenReadable) = schedules.filter { it.rule is ScheduleRule.When && it.state == "ACTIVE" }.sortedWith(byTitle)
            .partition { it.condition?.cantRead == true }
        val (tasksCantRead, tasksReadable) = waitingTasks.sortedWith(byTaskTitle).partition { it.condition.cantRead }
        // Can't read first: the rows that need the owner lead the group.
        val waiting = whenCantRead.map { TimelineItem.Schedule(it, null) } + tasksCantRead.map { TimelineItem.Task(it) } +
            whenReadable.map { TimelineItem.Schedule(it, null) } + tasksReadable.map { TimelineItem.Task(it) }
        val paused = schedules.filter { it.state == "PAUSED" || it.state == "HELD" }
            .sortedWith(compareBy<ScheduleView> { if (it.state == "HELD") 0 else 1 }.then(byTitle))

        for (s in schedules) if (s.state == "ACTIVE") s.nextDueAt?.let { place(TimelineItem.Schedule(s, it), it) }
        for (card in drafts) card.`when`?.firstRunAt?.let { place(TimelineItem.Draft(card, it), it) }
        val isToday = { run: ScheduleRunView -> parse(run.plannedAt)?.let { localParts(it, timezone).dayNumber == today } == true }
        val shownRuns = timelineRuns(runs, isToday)
        val shown = shownRuns.map { it.run }
        // A streak of MISSED runs of one schedule (two or more, with no other run of it between) shows as one item at its last slot.
        val streakOf = mutableMapOf<String, List<ScheduleRunView>>()
        for (list in shown.groupBy { it.scheduleId }.values) {
            var streak = mutableListOf<ScheduleRunView>()
            fun close() { if (streak.size > 1) streak.forEach { streakOf[it.id] = streak }; streak = mutableListOf() }
            for (run in list.sortedBy { parse(it.plannedAt) ?: Instant.EPOCH }) if (run.state == "MISSED") streak += run else close()
            close()
        }
        val collapsed = mutableSetOf<List<ScheduleRunView>>()
        for ((run, ahead) in shownRuns) {
            val schedule = byId[run.scheduleId] ?: continue
            val streak = streakOf[run.id]
            if (streak == null) place(TimelineItem.Run(schedule, run, run.plannedAt, ahead), run.plannedAt)
            else if (collapsed.add(streak)) place(TimelineItem.Missed(schedule, streak, streak.last().plannedAt), streak.last().plannedAt)
        }

        val byTime = compareBy<Pair<Int, TimelineItem>> { it.second.at?.let(::parse)?.toEpochMilli() ?: 0L }.thenBy { it.first }
        val groups = mutableListOf<TimelineGroup>()
        if (waiting.isNotEmpty()) groups += TimelineGroup(GroupKey.condition, l10n.t(ConditionCopy.group), waiting.size.toString(), waiting)
        for (day in days.keys.sorted()) {
            val items = days.getValue(day).sortedWith(byTime).map { it.second }
            val at = items.firstOrNull()?.at?.let(::parse) ?: continue
            val offset = day - today
            val p = localParts(at, timezone)
            groups += if (offset == 0 || offset == 1) {
                TimelineGroup(if (offset == 0) GroupKey.today else GroupKey.tomorrow,
                    l10n.t(if (offset == 0) C.groups.getValue("TODAY") else C.groups.getValue("TOMORROW")), dayWithWeekdayText(at, timezone, l10n), items)
            } else {
                // A day group's id is its weekday, in every language.
                TimelineGroup(GroupKey.day, word(C.weekdays, p.weekday, l10n), dateText(at, timezone, l10n), items, p.weekday)
            }
        }
        if (later.isNotEmpty()) groups += TimelineGroup(GroupKey.later, l10n.t(C.groups.getValue("LATER")), null, later.sortedWith(byTime).map { it.second })
        if (paused.isNotEmpty()) {
            groups += TimelineGroup(GroupKey.paused, l10n.t(C.groups.getValue("PAUSED")), paused.size.toString(), paused.map { TimelineItem.Schedule(it, null) })
        }
        return groups
    }

    // The envelope card: Now / Asked

    internal val accessOrder = mapOf("CHECK_ONLY" to 0, "OPEN_PR" to 1, "LAND" to 2)

    /** The parts of [after] wider than [before], in the card's order (schedule-envelope.ts widenedParts). */
    fun widenedParts(before: ScheduleEnvelope, after: ScheduleEnvelope): List<String> = buildList {
        if (after.workspaceId != before.workspaceId) add("WORKSPACE")
        if ((accessOrder[after.accessLevel] ?: 0) > (accessOrder[before.accessLevel] ?: 0)) add("ACCESS_LEVEL")
        if (after.runsPerWeek > before.runsPerWeek) add("RUNS_PER_WEEK")
        if (after.commandHash != null && after.commandHash != before.commandHash) add("PROBE_COMMAND")
        if (after.diagnosticCommands.any { it !in before.diagnosticCommands }) add("DIAGNOSTIC_COMMANDS")
    }

    /** One side of an envelope card. [lead] is the part set in bold on Asked ("Daily 10:00", "Open a PR"). */
    data class EnvelopeSide(val lead: String, val detail: String, val text: String)
    data class EnvelopeSides(val now: EnvelopeSide?, val asked: EnvelopeSide)

    /** The part a card is about: access first, then where it runs, how often. */
    internal fun headPart(widens: List<String>): String? = listOf("ACCESS_LEVEL", "WORKSPACE", "PROBE_COMMAND", "DIAGNOSTIC_COMMANDS", "RUNS_PER_WEEK").firstOrNull { it in widens }

    /** An envelope card's Now and Asked lines (board 2/2 ② ③). */
    fun envelopeSides(widens: List<String>, now: ScheduleEnvelope?, asked: ScheduleEnvelope, ruleNow: ScheduleRule? = null,
                      ruleAsked: ScheduleRule? = null, workspaceNames: Map<String, String> = emptyMap(), l10n: OrbitL10n = EN): EnvelopeSides {
        val part = headPart(widens)
        fun side(e: ScheduleEnvelope, rule: ScheduleRule?, isNow: Boolean): EnvelopeSide {
            if (part == "ACCESS_LEVEL") {
                val a = accessCopy(e.accessLevel, l10n)
                val detail = if (isNow) a.brief else a.detail
                return EnvelopeSide(a.label, detail, l10n.t(C.EnvelopeCard.accessSide, mapOf("label" to a.label, "detail" to detail)))
            }
            if (part == "PROBE_COMMAND") {
                // The command verbatim on both sides: what was approved, and what Allow would approve (board ⑥).
                val command = rule?.condition?.command ?: ""
                return EnvelopeSide(command, "", command)
            }
            if (part == "DIAGNOSTIC_COMMANDS") {
                // Now reads the schedule's own rule (its list is the approved one), Asked the proposed rule.
                val commands = (rule as? ScheduleRule.When)?.diagnosticCommands ?: e.diagnosticCommands
                val text = if (commands.isEmpty()) l10n.t(ScheduleConditionCopy.diagnosticsNone) else commands.joinToString("; ")
                return EnvelopeSide(text, "", text)
            }
            val costs = runsOnlyText(e.runsPerWeek, l10n)
            val lead = if (part == "WORKSPACE") workspaceNames[e.workspaceId] ?: e.workspaceId
                else rule?.let { ruleText(it, RuleForm.short, l10n) } ?: ""
            return EnvelopeSide(lead, costs, if (lead.isEmpty()) capitalize(costs) else "$lead${C.separator}$costs")
        }
        return EnvelopeSides(now?.let { side(it, ruleNow, true) }, side(asked, ruleAsked ?: ruleNow, false))
    }

    /** "Let Codex stable check open PRs?" */
    fun envelopeTitle(title: String, widens: List<String>, workspaceName: String? = null, accessLevel: String? = null,
                      l10n: OrbitL10n = EN): String {
        val part = headPart(widens) ?: "RUNS_PER_WEEK"
        if (part == "DIAGNOSTIC_COMMANDS") return l10n.t(ScheduleConditionCopy.diagnosticsTitle, mapOf("title" to title))
        if (part == "ACCESS_LEVEL" && accessLevel == "LAND") return l10n.t(C.EnvelopeCard.landTitle, mapOf("title" to title))
        val key = C.EnvelopeCard.titles[part] ?: return ""
        return l10n.t(key, mapOf("title" to title, "workspace" to (workspaceName ?: "{workspace}")))
    }

    /** The card's decline button: "Keep check only", "Keep weekly", else "Keep as it is". */
    fun keepLabel(widens: List<String>, now: ScheduleEnvelope?, workspaceName: String? = null, l10n: OrbitL10n = EN): String {
        val part = headPart(widens)
        if (part == "ACCESS_LEVEL" && now?.accessLevel == "CHECK_ONLY") return l10n.t(C.keep.getValue("ACCESS_LEVEL"))
        if (part == "RUNS_PER_WEEK" && now?.runsPerWeek == 1) return l10n.t(C.keep.getValue("RUNS_PER_WEEK"))
        if (part == "WORKSPACE" && workspaceName != null) return l10n.t(C.keep.getValue("WORKSPACE"), mapOf("workspace" to workspaceName))
        if (part == "PROBE_COMMAND") return l10n.t(ScheduleConditionCopy.keep)
        if (part == "DIAGNOSTIC_COMMANDS") return l10n.t(ScheduleConditionCopy.diagnosticsKeep)
        return l10n.t(C.keep.getValue("other"))
    }

    /** The note under an envelope card. */
    fun envelopeNote(widens: List<String>, l10n: OrbitL10n = EN): String =
        if ("PROBE_COMMAND" in widens) l10n.t(ScheduleConditionCopy.commandNote)
        else if ("DIAGNOSTIC_COMMANDS" in widens) l10n.t(ScheduleConditionCopy.diagnosticsNote)
        else if ("ACCESS_LEVEL" in widens) l10n.t(C.sentences, mapOf("first" to l10n.t(C.EnvelopeCard.appliesFromNextRun),
            "second" to l10n.t(C.EnvelopeCard.checkedEachRun)))
        else l10n.t(C.EnvelopeCard.appliesFromNextRun)

    /** A widen card in Waiting on you: "<reason> Now: Check only. Asked: Open a PR · edits in its own worktree…". */
    fun widenWaitingText(reason: String, widens: List<String>, now: ScheduleEnvelope?, asked: ScheduleEnvelope,
                         ruleNow: ScheduleRule? = null, ruleAsked: ScheduleRule? = null,
                         workspaceNames: Map<String, String> = emptyMap(), l10n: OrbitL10n = EN): String {
        val sides = envelopeSides(widens, now, asked, ruleNow, ruleAsked, workspaceNames, l10n)
        val access = headPart(widens) == "ACCESS_LEVEL"
        val nowText = sides.now?.let { if (access) it.lead else it.text } ?: ""
        val askedText = if (access) "${sides.asked.lead}${C.separator}${sides.asked.detail}" else sides.asked.text
        return l10n.t(C.Waiting.widenBody, mapOf("reason" to reason, "now" to nowText, "asked" to askedText)).trim(' ', '\t')
    }

    /** The pieces an envelope card draws, from the card and the schedule it changes. */
    data class EnvelopeCardText(val title: String, val now: EnvelopeSide?, val asked: EnvelopeSide, val keep: String, val note: String)

    fun envelopeCard(card: ScheduleCard, scheduleTitle: String?, ruleNow: ScheduleRule?, l10n: OrbitL10n = EN): EnvelopeCardText? {
        val envelope = card.envelope ?: return null
        val names = mutableMapOf<String, String>()
        for (lines in listOfNotNull(envelope.now, envelope.asked)) lines.runsIn.workspaceName?.let { names[lines.runsIn.workspaceId] = it }
        val ruleAsked = ScheduleRule.parse(card.proposed?.get("rule"))
        val sides = envelopeSides(envelope.widens, envelope.now?.envelope, envelope.asked.envelope, ruleNow, ruleAsked, names, l10n)
        val title = card.title ?: scheduleTitle ?: ""
        return EnvelopeCardText(envelopeTitle(title, envelope.widens, envelope.asked.runsIn.workspaceName, envelope.asked.may.accessLevel, l10n),
            sides.now, sides.asked, keepLabel(envelope.widens, envelope.now?.envelope, envelope.now?.runsIn?.workspaceName, l10n),
            envelopeNote(envelope.widens, l10n))
    }

    // History and the change line

    /** Who a history entry names ([who] the closed-set key, [text] its word). */
    data class HistoryWho(val who: String, val text: String)

    /** Who a history entry names: You, Session or Run — and You allowed for a change a session or a run asked for that
     * grew the envelope, which only the owner's Allow can apply (§4). A team names the member who allowed it, and says a member
     * made a change by hand, which keeps nobody. */
    fun historyWho(changedBy: String, before: JsonObject?, after: JsonObject?, l10n: OrbitL10n = EN, allowedByUserId: String? = null,
        reader: TeamAccounts.Reader? = null): HistoryWho {
        if (changedBy != "USER") {
            val b = ScheduleEnvelope.parse(before?.get("envelope"))
            val a = ScheduleEnvelope.parse(after?.get("envelope"))
            if (b != null && a != null && widenedParts(b, a).isNotEmpty()) return HistoryWho("ALLOWED",
                reader?.decidedBy(allowedByUserId, l10n)?.let { l10n.t(C.History.whoMember.getValue("ALLOWED"), mapOf("name" to it)) }
                    ?: l10n.t(C.History.who.getValue("ALLOWED")))
        } else if (reader != null) return HistoryWho("USER", l10n.t(C.History.whoMember.getValue("USER")))
        return HistoryWho(changedBy, word(C.History.who, changedBy, l10n))
    }

    /** OrbitKit's `JSONValue.asString`: a string, a number or a boolean as text; null for anything else. */
    internal fun asString(value: JsonElement?): String? =
        (value as? JsonPrimitive)?.takeIf { it !is JsonNull }?.content

    /** A new prompt or intent as its change line says it: one line of at most 120 characters; Open shows the whole text. */
    internal fun promptChangeText(text: String): String {
        val flat = text.trim().split(Regex("\\s+")).joinToString(" ")
        return if (flat.length <= 120) flat else flat.take(119).trimEnd() + "…"
    }

    internal fun fieldValueText(field: String, value: JsonElement?, names: Map<String, String>, l10n: OrbitL10n = EN): String {
        if (value == null || value is JsonNull) return if (field == "endAt") l10n.t(C.History.noEnd) else ""
        val text = asString(value)
        return when (field) {
            "accessLevel" -> C.access[text ?: ""]?.let { l10n.t(it.label) } ?: text ?: ""
            "workspaceId" -> names[text ?: ""] ?: text ?: ""
            else -> text ?: ""
        }
    }

    /** What a revision changed: [field] is the label the change line lowercases. */
    data class RecordParts(val field: String?, val text: String)

    internal fun ruleChangeText(before: ScheduleRule?, after: ScheduleRule, l10n: OrbitL10n = EN): RecordParts {
        val bt = before?.time
        val at = after.time
        if (before != null && bt != null && at != null) {
            val sameShape = when {
                before is ScheduleRule.Daily && after is ScheduleRule.Daily -> true
                before is ScheduleRule.Weekly && after is ScheduleRule.Weekly -> before.weekdays == after.weekdays
                else -> false
            }
            val ruleLabel = l10n.t(C.History.fields.getValue("rule"))
            if (sameShape && bt != at) return RecordParts(ruleLabel, l10n.t(C.History.change, mapOf("field" to ruleLabel, "before" to bt, "after" to at)))
            if (bt == at) {
                // "Daily → Mondays 10:00": the time is said once, after the arrow. Every language's short rule ends in its time.
                var was = ruleText(before, RuleForm.short, l10n).dropLast(bt.length).trimEnd(' ')
                if (was.endsWith(" at")) was = was.dropLast(3)
                return RecordParts(null, l10n.t(C.History.ruleChange, mapOf("before" to was, "after" to ruleText(after, RuleForm.short, l10n))))
            }
        }
        return RecordParts(null, l10n.t(C.History.ruleChange, mapOf("before" to (before?.let { ruleText(it, RuleForm.short, l10n) } ?: ""),
            "after" to ruleText(after, RuleForm.short, l10n))))
    }

    /** What a revision changed, as one line: "Time 10:00 → 09:00", "Access → Open a PR", "Prompt: …", "Daily → Mondays
     * 10:00", "Name: Codex check → Codex stable check", "Created · Check only · up to 7 runs a week", "Paused". */
    /** "goal reached": why a schedule ended, or nothing for a reason this build does not know. */
    private fun endedReasonText(reason: JsonElement?, l10n: OrbitL10n): String =
        C.endedReasons[asString(reason) ?: ""]?.let { l10n.t(it) } ?: ""

    fun recordParts(revision: Int, before: JsonObject?, after: JsonObject, names: Map<String, String> = emptyMap(),
                    l10n: OrbitL10n = EN): RecordParts {
        if (revision == 1 || before == null) {
            val envelope = ScheduleEnvelope.parse(after["envelope"])
            val access = asString(after["accessLevel"]) ?: envelope?.accessLevel
            return RecordParts(null, l10n.t(C.History.created, mapOf(
                "access" to (access?.let { accessCopy(it, l10n).label } ?: ""),
                "runs" to (envelope?.let { runsOnlyText(it.runsPerWeek, l10n) } ?: ""),
            )))
        }
        val state = asString(after["state"])
        if (state != null) {
            if (state == "PAUSED") return RecordParts(null, l10n.t(C.History.paused))
            if (state == "ENDED") return RecordParts(null, l10n.t(C.History.ended, mapOf("reason" to endedReasonText(after["endedReason"], l10n))))
            if (state == "ACTIVE") return RecordParts(null, l10n.t(C.History.resumed))
        }
        val fields = after.keys.filter { it != "envelope" && it != "endedReason" }.sorted()
        val key = fields.firstOrNull { it == "rule" } ?: fields.firstOrNull { it == "accessLevel" } ?: orderedFirst(fields)
            ?: return RecordParts(null, "")
        if (key == "rule") ScheduleRule.parse(after["rule"])?.let { return ruleChangeText(ScheduleRule.parse(before["rule"]), it, l10n) }
        val label = word(C.History.fields, key, l10n)
        val a = fieldValueText(key, after[key], names, l10n)
        return when (key) {
            "prompt", "intent" -> RecordParts(label, l10n.t(C.History.changeText, mapOf("field" to label, "after" to promptChangeText(a))))
            "title" -> RecordParts(label, l10n.t(C.History.changeText,
                mapOf("field" to label, "after" to "${fieldValueText(key, before[key], names, l10n)} → $a")))
            "accessLevel" -> RecordParts(label, l10n.t(C.History.changeTo, mapOf("field" to label, "after" to a)))
            else -> RecordParts(label, l10n.t(C.History.change,
                mapOf("field" to label, "before" to fieldValueText(key, before[key], names, l10n), "after" to a)))
        }
    }

    /** The web takes the first key the change wrote; the field list's order (`history.fields`) stands in for it, as on
     * OrbitKit, so the two clients agree. */
    internal fun orderedFirst(fields: List<String>): String? =
        listOf("title", "prompt", "intent", "rule", "timezone", "endAt", "accessLevel", "workspaceId")
            .firstOrNull { it in fields } ?: fields.firstOrNull()

    /** A person's rename as the history says it (§8.4 *Rename*): "Renamed from “Codex check”". Null for any other record,
     * an agent's new title included (OrbitKit `renamedText`). */
    fun renamedText(record: ScheduleChangeRecord, l10n: OrbitL10n = EN): String? {
        if (record.changedBy != "USER" || record.after.keys != setOf("title")) return null
        val before = record.before ?: return null
        return l10n.t(C.History.renamed, mapOf("title" to (asString(before["title"]) ?: "")))
    }

    /** The title a rename field would save: trimmed, and null when that is empty or the name it opened with. */
    fun renameTitle(draft: String, from: String): String? = draft.trim().takeIf { it.isNotEmpty() && it != from.trim() }

    fun recordText(record: ScheduleChangeRecord, names: Map<String, String> = emptyMap(), l10n: OrbitL10n = EN): String =
        recordParts(record.revision, record.before, record.after, names, l10n).text

    /** The change line in a session: "Changed Codex stable check: time 10:00 → 09:00", or for an end "Ended Release 2.0
     * freeze watch: goal reached · by this run". */
    fun changeLineText(title: String, revision: Int, changedBy: String, before: JsonObject?, after: JsonObject,
                       names: Map<String, String> = emptyMap(), l10n: OrbitL10n = EN, reader: TeamAccounts.Reader? = null): String {
        if (asString(after["state"]) == "ENDED") {
            val reason = endedReasonText(after["endedReason"], l10n)
            // A change by hand keeps nobody: a team says a member made it.
            val by = reader?.takeIf { changedBy == "USER" }?.decidedBy(null, l10n)?.let { l10n.t(C.Record.byMember, mapOf("name" to it)) }
                ?: l10n.t(when (changedBy) { "RUN" -> C.Record.byThisRun; "USER" -> C.Record.byYou; else -> C.Record.byASession })
            return l10n.t(C.Record.ended, mapOf("title" to title, "reason" to reason, "by" to by))
        }
        val parts = recordParts(revision, before, after, names, l10n)
        val change = if (parts.field != null && parts.text.startsWith(parts.field)) lowerFirst(parts.text) else parts.text
        return l10n.t(C.Record.changed, mapOf("title" to title, "change" to change))
    }

    fun changeLineText(record: ScheduleChangeRecord, names: Map<String, String> = emptyMap(), l10n: OrbitL10n = EN,
                       reader: TeamAccounts.Reader? = null): String =
        changeLineText(record.title, record.revision, record.changedBy, record.before, record.after, names, l10n, reader)

    /** The change line's parts for drawing: "Changed " + bold title + ": rest". */
    data class ChangeLineParts(val lead: String, val title: String, val rest: String)

    fun changeLineParts(record: ScheduleChangeRecord, names: Map<String, String> = emptyMap(), l10n: OrbitL10n = EN,
                        reader: TeamAccounts.Reader? = null): ChangeLineParts {
        val text = changeLineText(record, names, l10n, reader)
        val at = if (record.title.isEmpty()) -1 else text.indexOf(record.title)
        if (at < 0) return ChangeLineParts(text, "", "")
        return ChangeLineParts(text.substring(0, at), record.title, text.substring(at + record.title.length))
    }

    // Waiting on you

    data class WaitingText(val title: String, val kind: String, val body: String, val actions: List<String>, val alwaysAllow: String? = null)

    internal const val summaryMax = 120

    /** The failure clause a failure card and its push say (S5 `failedWaitingClause`): a REPORTED_FAILED run's own summary,
     * one line of at most 120 characters with no closing full stop, else the reason's clause. */
    internal fun failedWaitingClause(failureReason: String?, reasonText: String?, summary: String?, l10n: OrbitL10n = EN): String =
        reportedFailureClause(failureReason, reasonText, summary, l10n) ?: failureClause(failureReason, reasonText, l10n)
            ?: l10n.t(C.failureReasons.getValue("REPORTED_FAILED"))

    /** A REPORTED_FAILED run's clause with its own summary (shared `reportedFailureClause`), or null when the run has none,
     * or the server wrote its own reasonText. */
    internal fun reportedFailureClause(failureReason: String?, reasonText: String?, summary: String?, l10n: OrbitL10n = EN): String? {
        if (reasonText != null) return null
        val template = C.failureReasonsWithSummary[failureReason ?: ""] ?: return null
        // A closing full stop, Latin or ideographic (U+3002), is dropped.
        val flat = (summary ?: "").split(Regex("\\s+")).filter { it.isNotEmpty() }.joinToString(" ").trimEnd('.', '\u3002')
        if (flat.isEmpty()) return null
        val clipped = if (flat.length <= summaryMax) flat else flat.take(summaryMax - 1).trim(' ', '\t') + "…"
        return l10n.t(template, mapOf("summary" to clipped))
    }

    data class PushText(val title: String, val body: String)

    /** A failure's push (S5 `scheduleFailedPush`): the card's title, and "The last run ended without a report. It keeps
     * running until you pause it." */
    fun failedPush(title: String, consecutiveFailures: Int, failureReason: String?, reasonText: String?, summary: String? = null,
                   plannedAt: String, timezone: String, l10n: OrbitL10n = EN): PushText {
        val card = failedWaiting(title, consecutiveFailures, failureReason, reasonText, summary, plannedAt, timezone, l10n)
        return PushText(card.title, l10n.t(C.Push.failedBody, mapOf("reason" to failedWaitingClause(failureReason, reasonText, summary, l10n))))
    }

    /** "Release 2.0 freeze watch ended itself". */
    fun goalReachedPushTitle(title: String, l10n: OrbitL10n = EN): String = l10n.t(C.Push.goalReachedTitle, mapOf("title" to title))

    /** A failed schedule's card: "Nightly pg spec sweep failed 3 runs in a row". */
    fun failedWaiting(title: String, consecutiveFailures: Int, failureReason: String?, reasonText: String?, summary: String? = null,
                      plannedAt: String, timezone: String, l10n: OrbitL10n = EN): WaitingText {
        val at = parse(plannedAt) ?: Instant.EPOCH
        return WaitingText(
            title = if (consecutiveFailures > 1) l10n.t(C.Waiting.failedTitleInARow, mapOf("title" to title, "count" to consecutiveFailures.toString()))
                else l10n.t(C.Waiting.failedTitle, mapOf("title" to title)),
            kind = l10n.t(C.Waiting.kindsSchedule),
            body = l10n.t(C.Waiting.failedBody, mapOf(
                "reason" to failedWaitingClause(failureReason, reasonText, summary, l10n),
                "when" to l10n.t(C.Dates.dateAt, mapOf("date" to dateText(at, timezone, l10n), "time" to localParts(at, timezone).time)),
            )),
            actions = listOf(l10n.t(C.Actions.openRun), l10n.t(C.Actions.pauseSchedule)))
    }

    /** A held schedule's card: "Weekly dependency audit is held". */
    fun heldWaiting(title: String, heldReason: String?, plannedAt: String, agentName: String? = null, workspaceName: String? = null,
                    now: Instant, timezone: String, l10n: OrbitL10n = EN): WaitingText {
        val held = heldClause(heldReason, agentName, workspaceName, l10n)
        val entry = heldReason?.let { C.heldReasons[it] }
        val agent = entry?.inWorkspace != null
        val reason = if (entry?.inWorkspace != null && agentName != null && workspaceName != null)
            l10n.t(entry.inWorkspace, mapOf("agent" to agentName, "workspace" to workspaceName))
            else held?.clause ?: ""
        return WaitingText(
            title = l10n.t(C.Waiting.heldTitle, mapOf("title" to title)),
            kind = l10n.t(C.Waiting.kindsSchedule),
            body = l10n.t(C.Waiting.heldBody, mapOf(
                "when" to pastWhenText(parse(plannedAt) ?: now, now, timezone, l10n),
                "reason" to reason,
                "until" to (held?.until ?: l10n.t(C.heldReasons.getValue("SESSION_REFUSED").until)),
            )),
            actions = listOf(l10n.t(if (agent) C.Actions.openAgentSettings else C.Actions.openSchedule), l10n.t(C.Actions.resume)))
    }

    /** A run's approval card: "Nightly pg spec sweep wants to run a command". */
    fun approvalWaiting(title: String, deadline: String, nextAt: String?, pattern: String, workspaceName: String, now: Instant,
                        timezone: String, l10n: OrbitL10n = EN): WaitingText {
        val deadlineTime = parse(deadline)?.let { localParts(it, timezone).time } ?: ""
        val next = nextAt?.let(::parse)?.let { lowerDay(dayText(it, now, timezone, l10n), l10n) } ?: ""
        return WaitingText(
            title = l10n.t(C.Waiting.approvalTitle, mapOf("title" to title)),
            kind = l10n.t(C.Waiting.kindsRun),
            body = l10n.t(C.Waiting.approvalBody, mapOf("deadline" to deadlineTime, "next" to next)),
            actions = listOf(l10n.t(C.Actions.alwaysAllow), l10n.t(C.Actions.allowOnce), l10n.t(C.Actions.deny)),
            alwaysAllow = l10n.t(C.Waiting.approvalAlwaysAllow, mapOf("pattern" to pattern, "workspace" to workspaceName)))
    }

    /** How long a run waits on an approval before it fails (§6.4): the approval card's deadline. */
    val approvalTimeout: Duration = Duration.ofHours(2)

    // A run's session

    /** "Scheduled run · planned 10:00, started 10:01 · access Check only". */
    fun runStripText(plannedAt: String, startedAt: String?, accessLevel: String, timezone: String, l10n: OrbitL10n = EN): String =
        l10n.t(C.RunSession.strip, mapOf(
            "planned" to (parse(plannedAt)?.let { localParts(it, timezone).time } ?: ""),
            "started" to (startedAt?.let(::parse)?.let { localParts(it, timezone).time } ?: "—"),
            "access" to accessCopy(accessLevel, l10n).label,
        ))

    /** "Run of Nov 13": the condition history's run label. */
    fun capitalizedRunOf(plannedAt: String, timezone: String, l10n: OrbitL10n = EN): String = capitalize(runOfText(plannedAt, timezone, l10n))

    /** The delete question's title: "Delete “Codex stable check”?". */
    fun deleteTitle(title: String, l10n: OrbitL10n = EN): String = l10n.t(C.DeleteConfirm.title, mapOf("title" to title))

    /** "run of Nov 13". */
    fun runOfText(plannedAt: String, timezone: String, l10n: OrbitL10n = EN): String =
        l10n.t(C.RunSession.runOf, mapOf("date" to (parse(plannedAt)?.let { dateText(it, timezone, l10n) } ?: "")))

    /** A run that has ended, which is when its report is drawn. */
    fun runEnded(state: String): Boolean = state in setOf("NO_CHANGE", "CHANGED", "FAILED", "MISSED", "SKIPPED", "HELD", "CANCELLED")

    /** Whether a run's report is a failure's line rather than "Reported: …". */
    fun runReportFailed(state: String): Boolean = state != "NO_CHANGE" && state != "CHANGED"

    data class FindingFacts(val newFinding: Boolean, val notified: Boolean)

    /** Whether this run's finding was new, and whether the owner was told (the web's `runFindingFacts`): the list's own
     * answer when it carries one, else worked out from the schedule's findings. */
    fun runFindingFacts(run: ScheduleRunView, findings: List<ScheduleFindingView>): FindingFacts {
        run.newFinding?.let { return FindingFacts(it, run.notified ?: false) }
        val key = run.key ?: return FindingFacts(false, false)
        val first = findings.firstOrNull { it.key == key }?.firstRunId ?: return FindingFacts(false, false)
        val finding = findings.first { it.key == key }
        val isNew = scheduleIdKey(first) == scheduleIdKey(run.id)
        return FindingFacts(isNew, isNew && finding.notifiedAt != null)
    }

    /** The record's Undo still applies: it has a door, nothing undid it, and it is not itself an undo. */
    fun recordUndoable(record: ScheduleChangeRecord): Boolean =
        record.undo != null && record.undoneByRevision == null && record.undoOfRevision == null

    /** "Reported: Changed · codex@0.49.0 · you were notified". */
    fun reportedText(state: String, key: String?, notified: Boolean = false, l10n: OrbitL10n = EN): String {
        val parts = mutableListOf(l10n.t(C.RunSession.reported, mapOf("state" to word(C.runStates, state, l10n))))
        if (!key.isNullOrEmpty()) parts += key
        if (notified) parts += l10n.t(C.Row.notified)
        return parts.joinToString(C.separator)
    }
}

/** OrbitKit `PublicID.storageKey`: either spelling of an id (UUID or base62 short id) in, one stable key out. */
internal fun scheduleIdKey(id: String): String = scheduleCanonicalId(id) ?: id

/** The UUID a public id spells, lowercase (the same reading as OwnerRequests' canonicalId). */
internal fun scheduleCanonicalId(value: String): String? {
    if (value.matches(Regex("[0-9a-fA-F]{8}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{4}-[0-9a-fA-F]{12}"))) return value.lowercase()
    val alphabet = "0123456789ABCDEFGHIJKLMNOPQRSTUVWXYZabcdefghijklmnopqrstuvwxyz"
    if (value.isEmpty() || value.length > 22 || value.any { it !in alphabet }) return null
    var number = java.math.BigInteger.ZERO
    value.forEach { number = number * java.math.BigInteger.valueOf(62) + java.math.BigInteger.valueOf(alphabet.indexOf(it).toLong()) }
    if (number.bitLength() > 128) return null
    val hex = number.toString(16).padStart(32, '0')
    return "${hex.take(8)}-${hex.substring(8, 12)}-${hex.substring(12, 16)}-${hex.substring(16, 20)}-${hex.substring(20)}"
}
