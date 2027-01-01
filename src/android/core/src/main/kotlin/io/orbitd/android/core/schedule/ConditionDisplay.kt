package io.orbitd.android.core.schedule

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.teams.TeamAccounts
import java.time.Duration
import java.time.Instant
import java.util.Locale

/**
 * A WHEN rule's words as the shared `SCHEDULE_CONDITION_COPY` (src/shared/src/schedule.ts) names them, as catalog keys: the When
 * lines of a create card, and an envelope card for a new probe command. ScheduleCopyParityTest holds them to the contract's
 * `conditionCopy`, key for key. A port of OrbitKit's `ScheduleConditionCopy`.
 */
object ScheduleConditionCopy {
    const val rulesShort = Projects.scheduleConditionRulesShort
    const val rulesLong = Projects.scheduleConditionRulesLong
    const val held = Projects.scheduleConditionHeld
    const val rearm = Projects.scheduleConditionRearm
    const val rearmWhenFalse = Projects.scheduleConditionRearmWhenFalse
    val rearmOps: Map<String, String> = mapOf(
        "GT" to Projects.scheduleConditionRearmOpsGt,
        "GTE" to Projects.scheduleConditionRearmOpsGte,
        "LT" to Projects.scheduleConditionRearmOpsLt,
        "LTE" to Projects.scheduleConditionRearmOpsLte,
        "EQ" to Projects.scheduleConditionRearmOpsEq,
        "EXIT_ZERO" to Projects.scheduleConditionRearmOpsExitZero,
    )
    const val repeat = Projects.scheduleConditionRepeat
    /** Plural on `count`; Chinese keeps a leading space in the unit, for "每{interval}" which has none. */
    val repeatUnits: Map<String, String> = mapOf("hours" to Projects.scheduleConditionRepeatUnitsHours, "minutes" to Projects.scheduleConditionRepeatUnitsMinutes)
    const val checked = Projects.scheduleConditionChecked
    const val checkedNoRunner = Projects.scheduleConditionCheckedNoRunner
    const val keepsAwake = Projects.scheduleConditionKeepsAwake
    const val seconds = Projects.scheduleConditionSeconds
    const val minutes = Projects.scheduleConditionMinutes
    const val hours = Projects.scheduleConditionHours
    const val mayRun = Projects.scheduleConditionMayRun
    const val diagnosticsTitle = Projects.scheduleConditionDiagnosticsTitle
    const val diagnosticsKeep = Projects.scheduleConditionDiagnosticsKeep
    const val diagnosticsNote = Projects.scheduleConditionDiagnosticsNote
    const val diagnosticsNone = Projects.scheduleConditionDiagnosticsNone
    /** A condition run's record, when its door refused commands (§7): one line, the commands verbatim. */
    const val refused = Projects.scheduleConditionRefused
    const val keep = Projects.scheduleConditionKeep
    const val commandNote = Projects.scheduleConditionCommandNote

    /** Every key above under its path in the contract's `conditionCopy`: what the parity test reads. */
    val contract: Map<String, String> = buildMap {
        put("rules.short", rulesShort); put("rules.long", rulesLong); put("held", held); put("rearm", rearm)
        put("rearmWhenFalse", rearmWhenFalse); put("repeat", repeat); put("checked", checked); put("checkedNoRunner", checkedNoRunner)
        put("keepsAwake", keepsAwake)
        put("seconds", seconds); put("minutes", minutes); put("hours", hours); put("keep", keep); put("commandNote", commandNote)
        put("mayRun", mayRun); put("diagnosticsTitle", diagnosticsTitle); put("diagnosticsKeep", diagnosticsKeep)
        put("diagnosticsNote", diagnosticsNote); put("diagnosticsNone", diagnosticsNone); put("refused", refused)
        rearmOps.forEach { (k, v) -> put("rearmOps.$k", v) }
        repeatUnits.forEach { (k, v) -> put("repeatUnits.$k", v) }
    }
}

/**
 * The words the condition surfaces add on the clients (condition-triggers board ④ ⑤ ⑥ and frame 2), as catalog keys: the Scheduled
 * page's group and readings, the inspector's Condition and How it checks blocks and history lines, a run's header, and the Waiting on
 * you cards. iOS is the reference (OrbitKit `ConditionCopy`); the web's `CONDITION_COPY` (web lib/conditions.ts) names the same keys.
 */
object ConditionCopy {
    const val group = Projects.conditionGroup
    const val cantRead = Projects.conditionCantRead
    /** A task row's second line: "Task · once, when 3 or more OSDs are in · HPC". */
    const val taskLine = Projects.conditionTaskLine
    const val justNow = Projects.conditionJustNow
    const val minutesAgo = Projects.conditionMinutesAgo
    const val hoursAgo = Projects.conditionHoursAgo
    const val daysAgo = Projects.conditionDaysAgo
    /** The inspector's reading: "checked 1 min ago". */
    const val checkedAgo = Projects.conditionChecked
    const val notReadYet = Projects.conditionNotReadYet
    const val conditionSection = Projects.conditionSectionsCondition
    const val howItChecks = Projects.conditionSectionsHowItChecks
    const val every = Projects.conditionEvery
    const val everyNoRunner = Projects.conditionEveryNoRunner
    const val approved = Projects.conditionApproved
    const val approvedByMember = Projects.conditionApprovedByMember
    /** "Fires above 90%", then the hold (" for 10 min"): the web's CONDITION_COPY.fires. */
    val fires: Map<String, String> = mapOf(
        "GT" to Projects.conditionFiresGt, "GTE" to Projects.conditionFiresGte, "LT" to Projects.conditionFiresLt,
        "LTE" to Projects.conditionFiresLte, "EQ" to Projects.conditionFiresEq, "EXIT_ZERO" to Projects.conditionFiresExitZero,
    )
    const val holdFor = Projects.conditionHeld
    /** "{fires}. {ready}": the firing line, then the re-arm line. */
    const val firing = Projects.conditionFiring
    /** "Ready again below 85%.": the web's CONDITION_COPY.readyAgain. */
    val readyAgain: Map<String, String> = mapOf(
        "GT" to Projects.conditionReadyAgainGt, "GTE" to Projects.conditionReadyAgainGte, "LT" to Projects.conditionReadyAgainLt,
        "LTE" to Projects.conditionReadyAgainLte, "EQ" to Projects.conditionReadyAgainEq, "EXIT_ZERO" to Projects.conditionReadyAgainExitZero,
    )
    const val readyAgainWhenFalse = Projects.conditionReadyWhenFalse
    /** The history's lines ("Fired · 90.4% for 10 min": the word, then the reading) and their chips. */
    const val historyFired = Projects.conditionHistoryFired
    const val historyFiredAgain = Projects.conditionHistoryFiredAgain
    const val historyReadyAgain = Projects.conditionHistoryReadyAgain
    const val historyCantRead = Projects.conditionHistoryCantRead
    const val historyReadAgain = Projects.conditionHistoryReadAgain
    const val historyAsked = Projects.conditionHistoryAskedStillWaiting
    const val chipRun = Projects.conditionHistoryRun
    const val chipCondition = Projects.conditionHistoryCondition
    /** A run's session's header (board ⑤ ②): "Fired 03:12 · 90.4% for 10 min · Check only". */
    const val runFired = Projects.conditionFiredAt
    const val runFiredAgain = Projects.conditionFiredAgainAt
    /** Waiting on you (board ⑥ ①). */
    const val waitingKind = Projects.conditionWaitingKind
    const val pause = Projects.conditionActionsPause
    const val lookIntoIt = Projects.conditionActionsLookIntoIt
    const val keepWaiting = Projects.conditionActionsKeepWaiting
    const val stop = Projects.scheduleActionsStop
    /** The task create card (board frame 2): its title and the three lines a startWhen adds. */
    const val createTaskTitleKey = Projects.conditionCreateTaskTitle
    const val startsWhen = Projects.conditionFactsStartsWhen
    const val today = Projects.conditionFactsToday
    const val ifNever = Projects.conditionFactsIfNever
    /** The server's create-card lines, worded again in the reader's language (web CONDITION_COPY.startWhen). */
    const val startWhenChecked = Projects.conditionStartWhenChecked
    const val startWhenCheckedNoRunner = Projects.conditionStartWhenCheckedNoRunner
    const val startWhenExited = Projects.conditionStartWhenExited
    const val startWhenNotYet = Projects.conditionStartWhenNotYet
    const val startWhenAlreadyHolds = Projects.conditionStartWhenAlreadyHolds
    const val startWhenIfNever = Projects.conditionStartWhenIfNever

    /** The create card's title in English, for the approval card's own English headings (core/cards CardModels). */
    val createTaskTitle: String get() = ScheduleDisplay.EN.t(createTaskTitleKey)

    /** Every key above, so a test can word each in every language. */
    val all: List<String> = listOf(
        group, cantRead, taskLine, justNow, minutesAgo, hoursAgo, daysAgo, checkedAgo, notReadYet,
        conditionSection, howItChecks, every, everyNoRunner, approved, holdFor, firing, readyAgainWhenFalse, historyFired, historyFiredAgain,
        historyReadyAgain, historyCantRead, historyReadAgain, historyAsked, chipRun, chipCondition, runFired, runFiredAgain, waitingKind,
        pause, lookIntoIt, keepWaiting, stop, createTaskTitleKey, startsWhen, today, ifNever, startWhenChecked, startWhenCheckedNoRunner,
        startWhenExited, startWhenNotYet, startWhenAlreadyHolds, startWhenIfNever,
    ) + fires.values.sorted() + readyAgain.values.sorted()
}

/** The rules that turn a condition's reads into what the client draws: a port of OrbitKit's `ConditionDisplay`, function for
 * function. Pure, so it runs in `:core`'s unit tests. */
object ConditionDisplay {
    private val EN = ScheduleDisplay.EN
    private val C = ConditionCopy
    private val CC = ScheduleConditionCopy

    // Readings

    /** A number as a reading says it: "2", "6.9", "90.4", at most two decimals (the server's `readingText`). */
    fun numberText(value: Double): String {
        if (value == Math.rint(value) && Math.abs(value) < 1e15) return value.toLong().toString()
        val rounded = Math.round(value * 100) / 100.0
        if (rounded == Math.rint(rounded)) return rounded.toLong().toString()
        return String.format(Locale.ROOT, "%.2f", rounded).trimEnd('0')
    }

    /** A reading with its unit: "6.9%", "2 in", "412 GiB". */
    fun readingText(value: Double, unit: String?): String {
        val n = numberText(value)
        if (unit.isNullOrEmpty()) return n
        return if (unit == "%") "$n%" else "$n $unit"
    }

    /** How old a reading is: "just now", "1 min ago", "3 h ago", "3 days ago". */
    fun ageText(at: Instant, now: Instant, l10n: OrbitL10n = EN): String {
        val minutes = (maxOf(0L, Duration.between(at, now).seconds) / 60).toInt()
        if (minutes < 1) return l10n.t(C.justNow)
        if (minutes < 60) return l10n.t(C.minutesAgo, mapOf("count" to minutes.toString()))
        val hours = minutes / 60
        if (hours < 48) return l10n.t(C.hoursAgo, mapOf("count" to hours.toString()))
        return l10n.t(C.daysAgo, mapOf("count" to (hours / 24).toString()))
    }

    /** A row's reading where a timed row shows its time (board ④ ②): "6.9%" and "1 min ago". */
    data class RowReading(val value: String, val age: String?) {
        val text: String get() = listOfNotNull(value, age).joinToString(ScheduleCopy.separator)
    }

    /** Null before a first reading. */
    fun rowReading(value: Double?, unit: String?, at: String?, now: Instant, l10n: OrbitL10n = EN): RowReading? {
        value ?: return null
        return RowReading(readingText(value, unit), at?.let(ScheduleDisplay::parse)?.let { ageText(it, now, l10n) })
    }

    fun rowReading(reading: ScheduleConditionReading, now: Instant, l10n: OrbitL10n = EN): RowReading? =
        rowReading(reading.lastValue, reading.unit, reading.lastSampleAt, now, l10n)

    // The rows

    /** A WHEN schedule's or a waiting task's mark: the gauge in place of the circle, amber and "Can't read" when its probe cannot
     * be read. */
    fun circle(cantRead: Boolean, l10n: OrbitL10n = EN): ScheduleDisplay.CircleView =
        if (cantRead) ScheduleDisplay.CircleView(ScheduleDisplay.Circle.held, null,
            ScheduleDisplay.Tag(ScheduleDisplay.TagTone.held, l10n.t(C.cantRead)), gauge = true)
        else ScheduleDisplay.CircleView(ScheduleDisplay.Circle.open, gauge = true)

    /** A waiting task's second line: "Task · once, when 3 or more OSDs are in · HPC". */
    fun taskRowLine(task: ScheduleWaitingTask, l10n: OrbitL10n = EN): String {
        val parts = mutableListOf(l10n.t(C.taskLine, mapOf("condition" to ScheduleDisplay.lowerFirst(task.condition.text))))
        task.workspaceName?.takeIf { it.isNotEmpty() }?.let { parts += it }
        return parts.joinToString(ScheduleCopy.separator)
    }

    /** A task's waiting line (§6.2, Tasks): the server's "Waiting for: 3 or more OSDs are in", and the newest reading with its age
     * ("2 in · 3 min ago"); null once it fired or ended. */
    data class TaskWaiting(val line: String, val reading: String?)

    fun taskWaiting(startWhen: TaskStartWhenView?, now: Instant, l10n: OrbitL10n = EN): TaskWaiting? {
        val line = startWhen?.waitingLine ?: return null
        val reading = if (startWhen.state == "UNKNOWN") l10n.t(C.cantRead)
            else rowReading(startWhen.lastValue, startWhen.unit, startWhen.lastSampleAt, now, l10n)?.text
        return TaskWaiting(waitingLineWords(line, l10n), reading)
    }

    /** The server's "Waiting for: 3 or more OSDs are in", in the reader's language; any other line as it came. */
    fun waitingLineWords(line: String, l10n: OrbitL10n = EN): String =
        Regex("""^Waiting for: ([\s\S]+)$""").find(line)?.let { l10n.t(Projects.conditionTaskWaiting, mapOf("condition" to it.groupValues[1])) } ?: line

    // The When lines (shared `scheduleWhenLines`)

    /** "10 min", "45 s", "2 h". */
    fun durationText(seconds: Int, l10n: OrbitL10n = EN): String {
        if (seconds < 60) return l10n.t(CC.seconds, mapOf("count" to seconds.toString()))
        if (seconds < 7200 || seconds % 3600 != 0) return l10n.t(CC.minutes, mapOf("count" to Math.round(seconds / 60.0).toString()))
        return l10n.t(CC.hours, mapOf("count" to (seconds / 3600).toString()))
    }

    /** "2 hours", "hour", "90 minutes": a repeat's interval as the sentence says it. */
    private fun repeatIntervalText(seconds: Int, l10n: OrbitL10n): String =
        if (seconds % 3600 == 0) l10n.t(CC.repeatUnits.getValue("hours"), mapOf("count" to seconds / 3600))
        else l10n.t(CC.repeatUnits.getValue("minutes"), mapOf("count" to Math.round(seconds / 60.0).toInt()))

    /** "And again every 2 hours while it stays that way."; null with no repeat. */
    fun repeatText(seconds: Int?, l10n: OrbitL10n = EN): String? {
        seconds ?: return null
        return l10n.t(CC.repeat, mapOf("interval" to repeatIntervalText(seconds, l10n)))
    }

    /** A WHEN rule's lines worked out on the client, for a card from a server that sends none. */
    fun whenLines(condition: ScheduleWhenCondition, runner: String?, keepsWorkspaceAwake: Boolean = false,
                  diagnosticCommands: List<String> = emptyList(), l10n: OrbitL10n = EN): ScheduleWhenLines {
        val text = if (condition.holdSeconds > 0)
            l10n.t(CC.held, mapOf("condition" to condition.text, "duration" to durationText(condition.holdSeconds, l10n)))
            else condition.text
        val r = condition.rearm
        val op = r?.let { CC.rearmOps[it.op] }
        val rearm = if (r != null && op != null)
            l10n.t(CC.rearm, mapOf("rearm" to l10n.t(op, mapOf("value" to (r.value?.let { readingText(it, condition.unit) } ?: "")))))
            else l10n.t(CC.rearmWhenFalse)
        val interval = durationText(condition.intervalSeconds, l10n)
        val checked = runner?.let { l10n.t(CC.checked, mapOf("interval" to interval, "runner" to it)) }
            ?: l10n.t(CC.checkedNoRunner, mapOf("interval" to interval))
        return ScheduleWhenLines(text, l10n.t(ScheduleCopy.sentences, mapOf("first" to rearm, "second" to checked)), condition.command,
            repeatText(condition.repeatSeconds, l10n), if (keepsWorkspaceAwake) l10n.t(CC.keepsAwake) else null,
            if (diagnosticCommands.isEmpty()) null else ScheduleDiagnosticsLine(l10n.t(CC.mayRun), diagnosticCommands))
    }

    /** A create card's When lines (the server's English), worded again from the rule's condition and the runner the server named;
     * lines that do not read back as the server writes them stay as they came (shared `scheduleWhenLinesWords`). */
    fun whenLinesWords(lines: ScheduleWhenLines, condition: ScheduleWhenCondition, l10n: OrbitL10n = EN): ScheduleWhenLines {
        val runner = Regex(""" on ([^\n]+), no model\.$""").find(lines.detail)?.groupValues?.get(1)
        val commands = lines.diagnostics?.commands.orEmpty()
        val same = whenLines(condition, runner, lines.awake != null, commands)
        return if (same.detail == lines.detail && same.text == lines.text) whenLines(condition, runner, lines.awake != null, commands, l10n)
            else lines
    }

    /** The task create card's lines (the server's English) in the reader's language; a line that does not read back as the server
     * writes it stays as it came (web `startWhenLinesWords`). */
    fun startWhenLinesWords(lines: StartWhenCardLines, l10n: OrbitL10n = EN): StartWhenCardLines {
        val checked = Regex("""^Once\. Checked every (?:(\d+) )?(s|min|minute|hours?)(?: on ([\s\S]+))?, no model\.$""").find(lines.checked)
        fun every(): String {
            val n = checked!!.groupValues[1].ifEmpty { "1" }
            return when (val word = checked.groupValues[2]) {
                "s" -> l10n.t(CC.seconds, mapOf("count" to n))
                "min" -> l10n.t(CC.minutes, mapOf("count" to n))
                // Chinese keeps a leading space in this unit, for a sentence that has none before it; this one has.
                else -> l10n.t(CC.repeatUnits.getValue(if (word == "minute") "minutes" else "hours"), mapOf("count" to n.toInt())).trim()
            }
        }
        val today = Regex("""^([\s\S]+)\. (It already holds, so the task starts as soon as it is created|Not yet)\.$""").find(lines.today)
        val exited = today?.groupValues?.get(1)?.let { Regex("""^The check exited (.+)$""").find(it)?.groupValues?.get(1) }
        val reading = exited?.let { l10n.t(C.startWhenExited, mapOf("code" to it)) } ?: today?.groupValues?.get(1) ?: ""
        return lines.copy(
            checked = when {
                checked == null -> lines.checked
                checked.groupValues[3].isNotEmpty() -> l10n.t(C.startWhenChecked, mapOf("interval" to every(), "runner" to checked.groupValues[3]))
                else -> l10n.t(C.startWhenCheckedNoRunner, mapOf("interval" to every()))
            },
            today = today?.let { l10n.t(if (it.groupValues[2] == "Not yet") C.startWhenNotYet else C.startWhenAlreadyHolds, mapOf("reading" to reading)) }
                ?: lines.today,
            ifNever = if (lines.ifNever == EN.t(C.startWhenIfNever)) l10n.t(C.startWhenIfNever) else lines.ifNever,
            awake = if (lines.awake == EN.t(CC.keepsAwake)) l10n.t(CC.keepsAwake) else lines.awake,
        )
    }

    /** "Refused: ceph osd purge 3; rm -rf /tmp/x" for a run whose door refused commands; null for none. */
    fun refusedText(run: ScheduleRunView, l10n: OrbitL10n = EN): String? =
        run.refusedCommands.takeIf { it.isNotEmpty() }?.let { l10n.t(CC.refused, mapOf("commands" to it.joinToString("; "))) }

    /** The When line split for drawing: the condition in bold, the hold after it ("**Raw used above 90%** for 10 min"). */
    fun whenTextParts(lines: ScheduleWhenLines, condition: ScheduleWhenCondition?): Pair<String, String> {
        val text = condition?.text
        if (text == null || !lines.text.startsWith(text)) return lines.text to ""
        return text to lines.text.substring(text.length)
    }

    // The inspector (board ⑥ ② ③)

    private fun holdText(holdSeconds: Int, l10n: OrbitL10n): String =
        if (holdSeconds > 0) l10n.t(C.holdFor, mapOf("duration" to durationText(holdSeconds, l10n))) else ""

    /** "Fires above 90% for 10 min", without its full stop. */
    private fun firesText(compare: ConditionCompare, holdSeconds: Int, unit: String?, l10n: OrbitL10n): String {
        val template = C.fires[compare.op] ?: C.fires.getValue("EXIT_ZERO")
        return l10n.t(template, mapOf("value" to (compare.value?.let { readingText(it, unit) } ?: ""))) + holdText(holdSeconds, l10n)
    }

    /** "Fires above 90% for 10 min." */
    fun firingLine(compare: ConditionCompare, holdSeconds: Int, unit: String?, l10n: OrbitL10n = EN): String =
        firesText(compare, holdSeconds, unit, l10n) + "."

    /** "Ready again below 85%." */
    fun rearmLine(rearm: ConditionCompare?, unit: String?, l10n: OrbitL10n = EN): String {
        val template = rearm?.let { C.readyAgain[it.op] } ?: return l10n.t(C.readyAgainWhenFalse)
        return l10n.t(template, mapOf("value" to (rearm.value?.let { readingText(it, unit) } ?: "")))
    }

    /** The bar under the reading: where the reading, the firing line and the re-arm line sit on one scale (0…1). */
    data class Bar(val value: Double, val fire: Double, val fireLabel: String, val rearm: Double?, val rearmLabel: String?)

    /** The Condition block's lines: "6.9%" (null before a first reading), "checked 1 min ago", "Fires above 90% for 10 min. Ready
     * again below 85%.", the repeat, and "Can't read" while the probe cannot be read. */
    data class ConditionBlock(val reading: String?, val checked: String, val rule: String, val repeat: String?, val cantRead: String?,
        val bar: Bar?)

    fun bar(value: Double?, compare: ConditionCompare, rearm: ConditionCompare?, unit: String?): Bar? {
        val fire = compare.value
        if (compare.op == "EXIT_ZERO" || fire == null) return null
        val rearmValue = if (rearm?.op == "EXIT_ZERO") null else rearm?.value
        val most = maxOf(fire, rearmValue ?: 0.0, value ?: 0.0)
        val top = if (unit == "%" && most <= 100) 100.0 else most * 1.25
        if (top <= 0) return null
        fun at(v: Double) = minOf(1.0, maxOf(0.0, v / top))
        return Bar(at(value ?: 0.0), at(fire), readingText(fire, unit), rearmValue?.let(::at), rearmValue?.let { readingText(it, unit) })
    }

    fun conditionBlock(c: ConditionView, now: Instant, l10n: OrbitL10n = EN): ConditionBlock {
        val at = (c.lastReadAt ?: c.lastSampleAt)?.let(ScheduleDisplay::parse)
        return ConditionBlock(
            reading = c.lastValue?.let { readingText(it, c.unit) },
            checked = at?.let { l10n.t(C.checkedAgo, mapOf("age" to ageText(it, now, l10n))) } ?: l10n.t(C.notReadYet),
            rule = l10n.t(C.firing, mapOf("fires" to firesText(c.compare, c.holdSeconds, c.unit, l10n), "ready" to rearmLine(c.rearm, c.unit, l10n))),
            repeat = repeatText(c.repeatSeconds, l10n),
            cantRead = if (c.state == "UNKNOWN") l10n.t(C.cantRead) else null,
            bar = bar(c.lastValue, c.compare, c.rearm, c.unit),
        )
    }

    /** The How it checks block: "Every 5 min on workstation-gpu, without a model.", the command, "Read-only. Approved by you on Nov
     * 17.", and on Orbit Cloud that it keeps the workspace awake. */
    data class ChecksBlock(val every: String, val command: String, val approved: String, val awake: String?)

    fun checksBlock(c: ConditionView, timezone: String, l10n: OrbitL10n = EN, reader: TeamAccounts.Reader? = null): ChecksBlock {
        val interval = durationText(c.intervalSeconds, l10n)
        val every = c.runnerName?.let { l10n.t(C.every, mapOf("interval" to interval, "runner" to it)) }
            ?: l10n.t(C.everyNoRunner, mapOf("interval" to interval))
        val date = ScheduleDisplay.parse(c.approvedAt)?.let { ScheduleDisplay.dateText(it, timezone, l10n) } ?: ""
        // The approval keeps nobody: a team says a member gave it.
        val approved = reader?.decidedBy(null, l10n)?.let { l10n.t(C.approvedByMember, mapOf("name" to it, "date" to date)) }
            ?: l10n.t(C.approved, mapOf("date" to date))
        return ChecksBlock(every, c.command, approved, if (c.keepsWorkspaceAwake) l10n.t(CC.keepsAwake) else null)
    }

    /** One history line of a condition: "Fired · 90.4% for 10 min", "Ready again · 82.9%"; [runId] is the run a FIRED started,
     * which the line opens. */
    data class HistoryLine(val text: String, val chip: String, val runId: String?)

    fun historyLine(e: ConditionEventView, condition: ConditionView, l10n: OrbitL10n = EN): HistoryLine? {
        val reading = e.value?.let { readingText(it, condition.unit) } ?: ""
        val sep = ScheduleCopy.separator
        val chipCondition = l10n.t(C.chipCondition)
        return when (e.kind) {
            "FIRED" -> {
                val text = if (e.repeat) "${l10n.t(C.historyFiredAgain)}$sep$reading"
                    else "${l10n.t(C.historyFired)}$sep$reading${holdText(condition.holdSeconds, l10n)}"
                HistoryLine(text, if (e.runId != null) l10n.t(C.chipRun) else chipCondition, e.runId)
            }
            "READY_AGAIN" -> HistoryLine("${l10n.t(C.historyReadyAgain)}$sep$reading", chipCondition, null)
            "CANT_READ" -> HistoryLine(l10n.t(C.historyCantRead), chipCondition, null)
            "READ_AGAIN" -> HistoryLine("${l10n.t(C.historyReadAgain)}$sep$reading", chipCondition, null)
            "ASKED_STILL_WAITING" -> HistoryLine(l10n.t(C.historyAsked), chipCondition, null)
            else -> null
        }
    }

    // A run's session (board ⑤ ②)

    /** "Fired 03:12 · 90.4% for 10 min · Check only": what fired the run, in place of when it was planned. The value is the FIRED
     * event's that started this run; without the condition's read, the time alone. */
    fun runFiredText(run: ScheduleRunView, condition: ConditionView?, accessLevel: String, timezone: String, l10n: OrbitL10n = EN): String {
        val key = scheduleIdKey(run.id)
        val event = condition?.events?.firstOrNull { it.kind == "FIRED" && it.runId?.let(::scheduleIdKey) == key }
        val at = ScheduleDisplay.parse(event?.at ?: run.plannedAt)?.let { ScheduleDisplay.localParts(it, timezone).time } ?: ""
        val parts = mutableListOf(l10n.t(if (event?.repeat == true) C.runFiredAgain else C.runFired, mapOf("time" to at)))
        val value = event?.value
        if (condition != null && value != null) {
            val reading = readingText(value, condition.unit)
            parts += if (condition.holdSeconds > 0 && !event.repeat)
                l10n.t(CC.held, mapOf("condition" to reading, "duration" to durationText(condition.holdSeconds, l10n))) else reading
        }
        parts += ScheduleDisplay.accessCopy(accessLevel, l10n).label
        return parts.joinToString(ScheduleCopy.separator)
    }

    // Waiting on you (board ⑥ ①)

    /** The buttons a condition's card carries: Pause and Look into it on a can't-read card of a schedule, Look into it on a task's
     * and for a team's viewer ([mayWork] false), whom the server refuses the pause; the 30-day question's own two answers. */
    fun waitingActions(item: ConditionWaitingItem, scheduleId: String?, mayWork: Boolean = true, l10n: OrbitL10n = EN): List<String> {
        if (item.isStillWaiting) {
            // The question's own two answers are the client's words; any other label is the server's.
            val own = listOf(C.keepWaiting, C.stop)
            if (item.options.isEmpty()) return own.map { l10n.t(it) }
            return item.options.mapIndexed { i, o -> own.getOrNull(i)?.takeIf { EN.t(it) == o.label }?.let { l10n.t(it) } ?: o.label }
        }
        return if (scheduleId != null && mayWork) listOf(l10n.t(C.pause), l10n.t(C.lookIntoIt)) else listOf(l10n.t(C.lookIntoIt))
    }
}
