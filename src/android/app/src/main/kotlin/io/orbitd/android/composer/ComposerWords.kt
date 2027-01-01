package io.orbitd.android.composer

import androidx.compose.runtime.Composable
import androidx.compose.runtime.remember
import io.orbitd.android.core.cards.ModeCapsule
import io.orbitd.android.core.cards.ModeLine
import io.orbitd.android.core.cards.PermissionModeDisplay
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.Segment
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.protocol.PermissionModes
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.management.UsageRow
import io.orbitd.android.management.isoMs
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.util.Locale

/**
 * What the composer's data and other packages' files write in English — the mode capsule's reasons, a credential's name and why it
 * can't run, a usage window — in the reader's language: the composer draws them through here. A name somebody gave (an account, a key,
 * an engine, a model) is itself, and so is any sentence the catalog does not hold. OrbitKit `ComposerWords`, web `modelPickerCopy.ts`.
 */
internal class ComposerWords(val l10n: OrbitL10n) {
    private val english = l10n.language == UiLanguage.EN

    /** A sentence or a short word that names nothing. */
    fun word(english: String): String = WORDS[english]?.let { l10n.t(it) } ?: english

    /** [text] said again as whichever message of [keys] it is, with what it names; null when it is none of them. */
    private fun again(text: String, keys: Map<String, List<String>>, known: Map<String, String> = emptyMap()): String? =
        keys.firstNotNullOfOrNull { (key, names) -> values(text, key, names, known)?.let { l10n.t(key, it) } }

    /** What [text] names, read as the English message [key]: null when it is another one. [known] is what it is known to name. */
    private fun values(text: String, key: String, names: List<String>, known: Map<String, String>): Map<String, String>? {
        val marked = ENGLISH.t(key, known + names.mapIndexed { i, name -> name to (FIRST_MARK + i).toString() })
        val shape = marked.split(MARKS).joinToString("(.*?)") { Regex.escape(it) }
        val found = Regex(shape, RegexOption.DOT_MATCHES_ALL).matchEntire(text) ?: return null
        val named = MARKS.findAll(marked).map { names[it.value.single() - FIRST_MARK] }.toList()
        val read = known + named.zip(found.groupValues.drop(1))
        return read.mapValues { (name, value) -> said(name, value) ?: return null }
    }

    /** One value a message names: a mode or a person's app by its word here, anything else as it is. */
    private fun said(name: String, value: String): String? = when (name) {
        "mode", "asked", "from" -> LABELS[value]?.let(::mode)
        "who" -> WORDS[value]?.let { l10n.t(it) }
        "why" -> why(value)
        else -> value
    }

    // The permission mode

    fun mode(mode: String): String = MODES[mode]?.let { l10n.t(it) } ?: PermissionModes.label(mode)

    /** The capsule's word, or "Default → Auto" while a switch is under way ([ModeCapsule.label]). */
    fun label(capsule: ModeCapsule): String = modes(capsule).joinToString(" → ")

    /** [label] read aloud: an arrow is not a word ([ModeCapsule.spoken]). */
    fun spoken(capsule: ModeCapsule): String = modes(capsule).let { words ->
        if (words.size == 2) l10n.t(Sessions.pickerModeSwitchingTo, mapOf("from" to words[0], "to" to words[1])) else label(capsule)
    }

    private fun modes(capsule: ModeCapsule) = capsule.label.split(" → ").map { word -> LABELS[word]?.let(::mode) ?: word(word) }

    /** Why the capsule differs from the mode asked for ([ModeCapsule.Head]). */
    fun head(head: ModeCapsule.Head): ModeCapsule.Head = if (english) head else ModeCapsule.Head(
        again(head.lead, mapOf(Sessions.pickerModeRunningIn to MODE, Sessions.pickerModeStartsIn to MODE)) ?: head.lead,
        WORDS[head.text]?.let { l10n.t(it) } ?: again(head.text, REASONS) ?: askedAndChanged(head.text) ?: head.text)

    /** "You asked for Auto. Claude started in Default." — the change after what was asked for. */
    private fun askedAndChanged(text: String): String? {
        val end = text.indexOf(". ").takeIf { it > 0 } ?: return null
        val asked = again(text.take(end + 1), mapOf(Sessions.pickerModeAsked to MODE)) ?: return null
        return again(text.drop(end + 2).removeSuffix("."), CHANGES, NO_WHY)?.let { asked + it + asked.last() }
    }

    /** One mode change as the transcript says it, the mode a tag of its own to draw in bold ([ModeLine]). */
    fun line(line: ModeLine): List<Segment> {
        if (!english) for ((key, names) in LINES) {
            val values = values(line.text, key, names, NO_WHY + ("mode" to line.mode)) ?: continue
            return l10n.segments(key, values)
        }
        return listOf(Segment.Text(line.before), Segment.Tag(0, listOf(Segment.Text(line.mode))), Segment.Text(line.after))
    }

    /** What follows a change: ", not Bypass — Bypass can’t run on a root runner", ", not Auto — Haiku has no Auto". */
    private fun why(text: String): String? = when {
        text.isEmpty() -> ""
        text in WORDS -> word(text)
        else -> again(text, mapOf(Sessions.consoleModeWhyRoot to listOf("asked")))
            ?: text.split(Regex("(?= — )")).map { part ->
                again(part, mapOf(Sessions.consoleModeWhyNot to listOf("asked"), Sessions.consoleModeWhyNoAuto to listOf("model"))) ?: return null
            }.joinToString("")
    }

    /** The note under Auto on a model that has none ([PermissionModeDisplay.autoNote]). */
    fun autoNote(model: String, beforeStart: Boolean): String = if (english) PermissionModeDisplay.autoNote(model, beforeStart)
        else l10n.t(if (beforeStart) Sessions.pickerModeNoAutoStarts else Sessions.pickerModeNoAutoRuns, mapOf("model" to model))

    // The model menu

    /** A level the clients have no word for (an OpenCode model's own variant) keeps its own. */
    fun effort(effort: String?): String = EFFORTS[effort.orEmpty()]?.let { l10n.t(it) } ?: effortLabel(effort)

    /** A model's name, or who picks it: "Managed by OpenCode", "Picked by DeepSeek Harness", "No models configured"
     * ([ComposerCatalog.modelLabel]). */
    fun model(name: String): String = WORDS[name]?.let { l10n.t(it) }
        ?: again(name, mapOf(Sessions.pickerManagedBy to listOf("engine"), Sessions.pickerPickedBy to listOf("engine"))) ?: name

    /** A credential's name: somebody's own for a key or a pool, Orbit's word for an engine's own sign-in. */
    fun name(option: ProviderOption): String = when (option.kind) {
        CredentialKind.POOL -> option.label
        CredentialKind.KEY -> if (option.id == ProviderEngines.DSH) word(option.label) else option.label
        CredentialKind.LOGIN, CredentialKind.OPENCODE, CredentialKind.PI, CredentialKind.TEAM -> word(option.label)
    }

    /** Why a credential or an account can't run, with the arrow to what fixes it ([ProviderChoices.fixSuffix]). */
    fun reason(english: String, fix: String = ""): String =
        if (fix == ", sign in →") l10n.t(Sessions.pickerSignInSuffix, mapOf("reason" to word(english))) else word(english) + fix

    /** An account's quota beside its name ([quotaText]): "5h 96%", "Monthly limit 4% left", "env key", "Spent". */
    fun quota(english: String): String {
        val left = english.endsWith("% left")
        val (name, percent) = Regex("^(.+) (\\d+)%$").matchEntire(english.removeSuffix(" left"))?.destructured ?: return word(english)
        return if (left) l10n.t(Sessions.pickerQuotaLeft, mapOf("window" to window(name), "percent" to percent)) else "${window(name)} $percent%"
    }

    // Plan usage

    /** A usage window's name ([UsageRow.label], or its short form), with a bucket's or a model's own name kept. */
    fun window(label: String): String {
        WINDOWS[label]?.let { return l10n.t(it) }
        // "Weekly · Opus", and beside an account "Weekly Opus".
        if (label.startsWith("Weekly ")) return l10n.t(Sessions.composerWindowWeekly) + label.removePrefix("Weekly")
        // A Codex bucket with one window: "codex_other 5h limit".
        val (english, key) = WINDOWS.entries.firstOrNull { label.endsWith(" " + it.key) } ?: return label
        return label.removeSuffix(english) + l10n.t(key)
    }

    /** The heading over a group of windows: "Third-party (3P)", a bucket's "codex_other limit". */
    fun windowGroup(header: String): String = WORDS[header]?.let { l10n.t(it) }
        ?: again(header, mapOf(Sessions.composerWindowNamed to listOf("name"))) ?: header

    /** What a usage row reads ([UsageRow.reading]): its share, what is left of one that counts that, Cursor's dollars. */
    fun reading(row: UsageRow): String = row.headline?.let { again(it, mapOf(Sessions.pickerCursorCentsLeft to listOf("amount"))) ?: it }
        ?: if (row.remaining) l10n.t(Sessions.composerPercentRemaining, mapOf("percent" to row.percent)) else "${row.percent}%"

    /** Under a window's gauge, when it resets ([RunnerPage.resetsLine]), dated the reader's way. */
    fun resetsLine(row: UsageRow, nowMs: Long, zone: ZoneId = ZoneId.systemDefault()): String? {
        if (english) return RunnerPage.resetsLine(row, nowMs, zone)
        val at = isoMs(row.window.text("resetsAt"))?.let(Instant::ofEpochMilli)?.atZone(zone) ?: return null
        val today = at.toLocalDate() == Instant.ofEpochMilli(nowMs).atZone(zone).toLocalDate()
        val clock = if (today) "HH:mm" else "${l10n.t(Settings.machineSetupDateSameYearPattern)} EEE HH:mm"
        return l10n.t(Sessions.composerResetsAt, mapOf("time" to DateTimeFormatter.ofPattern(clock, Locale.SIMPLIFIED_CHINESE).format(at)))
    }

    companion object {
        /** Stand for the values of a message while it is read back; private use, so no text holds one. */
        private const val FIRST_MARK = '\uE000'
        private val MARKS = Regex("[\uE000-\uE00F]")
        private val MODE = listOf("mode")
        private val NO_WHY = mapOf("why" to "")

        private fun byEnglish(vararg keys: String): Map<String, String> = keys.associateBy { ENGLISH.t(it) }

        /** The English sentences and short words that name nothing, by what they say. */
        private val WORDS = byEnglish(
            // Why a credential can't run here, and how it signs in (ComposerCatalog, CursorRuntime.RunnerState, ClaudeRegionCopy).
            Settings.runnerEngineNotInstalled, Settings.poolNotSignedIn, Settings.runnerResourcesUpdate, Settings.claudeRegionNotSupported,
            Sessions.pickerCursorNotSupported, Sessions.pickerCursorUnsupportedVersion, Sessions.pickerNoApiKey, Sessions.pickerEffortDefault,
            Settings.runnerAccountFormerDefault, Settings.accountCopyEnvKey, Sessions.pickerGoogleAccount, Sessions.pickerOpenCodeSignIn,
            Sessions.pickerPiConfig, Sessions.pickerOwnSignIn, Sessions.pickerWorkspaceKey, Sessions.pickerConnectDeepSeek,
            Sessions.pickerAutomatic, Settings.poolStatusSpent, Sessions.pickerCodexPoolNotice, Settings.sharedLinksTurnedOffWord,
            Sessions.pickerKeyDeleted, Sessions.pickerDeleted,
            // The model's name where there is none, and a Cursor CLI model's settings (CursorRuntime.settingRows).
            Sessions.pickerRuntimeDefault, Settings.providersNoModelsConfigured, Sessions.composerContext, Sessions.pickerSpeed,
            Sessions.pickerStandard, Sessions.pickerFast,
            Sessions.composerThirdPartyModels,
            // The mode control (PermissionModeDisplay).
            Sessions.pickerModeUnconfirmed, Sessions.pickerModeScheduled, Sessions.pickerModeRootAsked, Sessions.pickerModePickAuto,
            Sessions.pickerModeSettledBelow, Sessions.consoleModeWhyScheduled, Sessions.consoleModeByYou, Sessions.consoleModeByWeb,
            Sessions.consoleModeByIphone, Sessions.consoleModeByMac, Sessions.consoleModeByAndroid, Sessions.consoleModeByTerminal,
        )

        private val WINDOWS = byEnglish(
            Settings.runnerQuotaFiveHour, Sessions.composerWindowFiveHourLimit, Sessions.composerWindowDailyLimit,
            Sessions.composerWindowWeeklyLimit, Sessions.composerWindowMonthlyLimit, Sessions.composerWindowAnnualLimit,
            Sessions.composerWindowWeeklyAll, Sessions.composerWindowUsageLimit, Sessions.composerWindowSecondaryLimit,
            Sessions.composerWindowFiveHour, Sessions.composerWindowFiveHourShort, Sessions.composerWindowDaily,
            Sessions.composerWindowWeekly, Sessions.composerWindowMonthly, Sessions.composerWindowAnnual, Sessions.composerWindowUsage,
            Sessions.composerWindowSecondary,
        )

        private val MODES = mapOf("default" to Sessions.pickerModeDefault, "plan" to Sessions.pickerModePlan,
            "acceptEdits" to Sessions.pickerModeAcceptEdits, "auto" to Sessions.pickerModeAuto, "dontAsk" to Sessions.pickerModeDontAsk,
            "bypassPermissions" to Sessions.pickerModeBypass)
        private val LABELS = MODES.keys.associateBy(PermissionModes::label)

        private val EFFORTS = mapOf("" to Sessions.pickerEffortDefault, "off" to Sessions.pickerEffortOff, "minimal" to Sessions.pickerEffortMinimal,
            "low" to Sessions.pickerEffortLow, "medium" to Sessions.pickerEffortMedium, "high" to Sessions.pickerEffortHigh,
            "xhigh" to Sessions.pickerEffortXhigh, "max" to Sessions.pickerEffortMax, "ultra" to Sessions.pickerEffortUltra)

        /** What the mode menu opens on, by the values each reason names. */
        private val REASONS = mapOf(Sessions.pickerModeRefused to MODE, Sessions.pickerModeRefusedReason to listOf("mode", "reason"),
            Sessions.pickerModeNoAutoAsked to listOf("model"), Sessions.pickerModeNoAutoKept to listOf("model"), Sessions.pickerModeAsked to MODE)
        private val CHANGES = mapOf(Sessions.consoleModeSetByOrbit to MODE, Sessions.consoleModeClaudeStartedIn to MODE,
            Sessions.consoleModeRestartedIn to MODE)
        /** The transcript's mode lines ([PermissionModeDisplay.lines]), by what each names past the mode. */
        private val LINES = mapOf(Sessions.consoleModeStartedIn to listOf("why"), Sessions.consoleModeResumedIn to listOf("why"),
            Sessions.consoleModeNowPicked to listOf("model"), Sessions.consoleModeSetByOrbit to emptyList(),
            Sessions.consoleModeSetByRunner to emptyList(), Sessions.consoleModeSetBy to listOf("who"),
            Sessions.consoleModeSetBackStarted to listOf("from"), Sessions.consoleModeSetBackRestarted to listOf("from"),
            Sessions.consoleModeClaudeStartedIn to emptyList(), Sessions.consoleModeRestartedIn to emptyList(),
            Sessions.consoleModeStaysInReason to listOf("asked", "reason"), Sessions.consoleModeStaysIn to listOf("asked"),
            Sessions.consoleModeChangedTo to emptyList())
    }
}

/** The catalog's English, which the composer's data keeps: a picker's state, a row's reason, a default for whoever names no language. */
internal val ENGLISH = OrbitL10n(UiLanguage.EN)

@Composable
internal fun composerWords(): ComposerWords {
    val l10n = LocalOrbitL10n.current
    return remember(l10n.language) { ComposerWords(l10n) }
}
