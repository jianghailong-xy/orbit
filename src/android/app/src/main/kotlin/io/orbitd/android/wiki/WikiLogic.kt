package io.orbitd.android.wiki

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.formatDate
import io.orbitd.android.core.i18n.generated.Wiki
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.teams.TeamAccounts
import java.time.Instant
import java.time.OffsetDateTime
import java.time.ZoneId
import java.time.format.DateTimeParseException
import java.util.Date
import java.util.TimeZone
import kotlinx.serialization.json.*

/** OrbitKit `RelativeTime`: ISO-8601 instants, and the web's ago/span words both clients print. */
internal object RelativeTime {
    fun parse(iso: String?): Instant? {
        if (iso.isNullOrEmpty()) return null
        return try { OffsetDateTime.parse(iso).toInstant() } catch (_: DateTimeParseException) {
            try { Instant.parse(iso) } catch (_: DateTimeParseException) { null }
        }
    }
    /** "45s", "12m", "3h 20m", "23h", "2d 4h", "12d" (web `formatSpan`). */
    fun span(seconds: Double, l10n: OrbitL10n = wikiEnL10n): String {
        val abs = maxOf(0.0, seconds)
        val minute = 60.0; val hour = 3600.0; val day = 86_400.0
        if (abs < minute) return l10n.t(Wiki.durSeconds, mapOf("s" to maxOf(1, abs.toInt())))
        if (abs < hour) return l10n.t(Wiki.durMinutes, mapOf("m" to (abs / minute).toInt()))
        if (abs < day) {
            val h = (abs / hour).toInt(); val m = ((abs % hour) / minute).toInt()
            return if (h < 6 && m > 0) l10n.t(Wiki.durHoursMinutes, mapOf("h" to h, "m" to m))
            else l10n.t(Wiki.durHours, mapOf("h" to h))
        }
        val d = (abs / day).toInt(); val h = ((abs % day) / hour).toInt()
        return if (d < 3 && h > 0) l10n.t(Wiki.durDaysHours, mapOf("d" to d, "h" to h))
        else l10n.t(Wiki.durDays, mapOf("d" to d))
    }
    fun seconds(from: Instant, to: Instant) = (to.toEpochMilli() - from.toEpochMilli()) / 1000.0
    /** "just now" under ten seconds, "3h 20m ago" above it (the web's `ago`); nil when unreadable. */
    fun ago(iso: String?, now: Instant, l10n: OrbitL10n = wikiEnL10n): String? {
        val date = parse(iso) ?: return null
        val diff = seconds(date, now)
        return if (diff < 10) l10n.t(Wiki.agoJustNow) else "${span(diff, l10n)} ago".let {
            if (l10n.language == UiLanguage.EN) it else l10n.t(Wiki.runWaited, mapOf("duration" to span(diff, l10n))).let { _ ->
                WikiHealthLogic.ago(iso, now, l10n)
            }
        }
    }
    /** OrbitKit `RelativeTime.format`, the time under a message: "just now", "12m ago", "3h ago", "2d ago", "1w ago", then "M/d". */
    fun format(iso: String?, now: Instant = Instant.now(), zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = wikiEnL10n): String? {
        val date = parse(iso) ?: return null
        val diff = seconds(date, now)
        val minute = 60.0; val hour = 3600.0; val day = 86_400.0; val week = 604_800.0
        return when {
            diff < minute -> l10n.t(Wiki.agoJustNow)
            diff < hour -> l10n.t(Wiki.agoMinutes, mapOf("n" to (diff / minute).toInt()))
            diff < day -> l10n.t(Wiki.agoHours, mapOf("n" to (diff / hour).toInt()))
            diff < week -> l10n.t(Wiki.agoDays, mapOf("n" to (diff / day).toInt()))
            diff < 4 * week -> l10n.t(Wiki.agoWeeks, mapOf("n" to (diff / week).toInt()))
            else -> date.atZone(zone).let { "${it.monthValue}/${it.dayOfMonth}" }
        }
    }
}

/** A part of the Wiki home's status line (OrbitKit `WikiStatusPart`). */
internal data class WikiStatusPart(val text: String, val tone: Tone = Tone.PLAIN, val mark: Mark = Mark.NONE,
    val link: Link = Link.NONE, val strong: Boolean = false,
    /** The folder tier's cost, on the wide line only (the web's `title`); null when there is nothing more to say. */
    val hint: String? = null) {
    enum class Tone { PLAIN, MUTED, WARN, ERROR }
    enum class Mark { NONE, CHECK, DOT, SPIN }
    enum class Link { NONE, SETTINGS, RUN }
}

internal object WikiHealthLogic {
    /** "just now", "4m ago", "2h ago", "1d ago", "3w ago" (web `wikiAgo`). */
    fun ago(iso: String?, now: Instant, l10n: OrbitL10n = wikiEnL10n): String {
        val date = RelativeTime.parse(iso) ?: return l10n.t(Wiki.agoJustNow)
        val diff = RelativeTime.seconds(date, now)
        val minute = 60.0; val hour = 3600.0; val day = 86_400.0
        return when {
            diff < minute -> l10n.t(Wiki.agoJustNow)
            diff < hour -> l10n.t(Wiki.agoMinutes, mapOf("n" to (diff / minute).toInt()))
            diff < day -> l10n.t(Wiki.agoHours, mapOf("n" to (diff / hour).toInt()))
            diff < 7 * day -> l10n.t(Wiki.agoDays, mapOf("n" to (diff / day).toInt()))
            else -> l10n.t(Wiki.agoWeeks, mapOf("n" to (diff / (7 * day)).toInt()))
        }
    }
    /** Hours up to three days, then days (web `wikiLag`). */
    fun lag(seconds: Int, l10n: OrbitL10n = wikiEnL10n): String {
        val s = maxOf(0, seconds)
        return when {
            s < 3600 -> l10n.t(Wiki.lagMinutes, mapOf("n" to s / 60))
            s < 3 * 86_400 -> l10n.t(Wiki.lagHours, mapOf("n" to s / 3600))
            else -> l10n.t(Wiki.lagDays, mapOf("n" to s / 86_400))
        }
    }
    /** The maintenance part of the line in the space's look (web `wikiMaintenanceParts`). */
    fun parts(health: WikiMaintenanceHealth, now: Instant, l10n: OrbitL10n = wikiEnL10n): List<WikiStatusPart> {
        val catchUp = WikiStatusPart(WikiHealthCopy.toCatchUp(health.backlog, l10n))
        return when (health.look) {
            "off" -> listOf(WikiStatusPart(WikiHealthCopy.maintenanceOff(l10n), tone = WikiStatusPart.Tone.MUTED),
                WikiStatusPart(WikiHealthCopy.setUp(l10n), link = WikiStatusPart.Link.SETTINGS))
            "running" -> listOf(WikiStatusPart(WikiHealthCopy.maintainingNow(ago(health.running?.startedAt ?: "", now, l10n), l10n),
                mark = WikiStatusPart.Mark.SPIN), catchUp)
            "behind" -> buildList {
                add(WikiStatusPart(WikiHealthCopy.maintenanceBehind(l10n), WikiStatusPart.Tone.WARN, WikiStatusPart.Mark.DOT, strong = true))
                add(WikiStatusPart(WikiHealthCopy.behindBy(health.backlog, lag(health.lagSeconds, l10n), l10n), WikiStatusPart.Tone.WARN))
                health.lastRunAt?.let { add(WikiStatusPart(WikiHealthCopy.lastRun(ago(it, now, l10n), l10n))) }
                if (health.dailyLimitReached) add(WikiStatusPart(WikiHealthCopy.dailyLimitReached(l10n)))
                else if (health.held?.reason == "review_queue_full") add(WikiStatusPart(WikiHealthCopy.reviewQueueFull(l10n)))
            }
            "failing" -> buildList {
                add(WikiStatusPart(WikiHealthCopy.failed(health.consecutiveFailures, l10n), WikiStatusPart.Tone.ERROR, WikiStatusPart.Mark.DOT, strong = true))
                health.lastOkAt?.let { add(WikiStatusPart(WikiHealthCopy.lastSuccess(ago(it, now, l10n), l10n))) }
                add(catchUp)
                if (health.lastRun?.sessionId != null || health.lastRun?.jobId != null) add(WikiStatusPart(WikiModeCopy.viewRun(l10n), link = WikiStatusPart.Link.RUN))
            }
            "ok" -> listOf(health.lastOkAt?.let { WikiStatusPart(WikiHealthCopy.maintained(ago(it, now, l10n), l10n), mark = WikiStatusPart.Mark.CHECK) }
                ?: WikiStatusPart(WikiHealthCopy.maintenanceOn(l10n)), catchUp)
            else -> emptyList()
        }
    }
    /** `●` before a dot, `✓` after a check, ` · ` between (web `wikiStatusText`): what TalkBack reads. */
    fun text(parts: List<WikiStatusPart>): String = parts.joinToString(" · ") { part ->
        (if (part.mark == WikiStatusPart.Mark.DOT) "● " else "") + part.text + (if (part.mark == WikiStatusPart.Mark.CHECK) " ✓" else "")
    }

    fun serverReason(health: WikiSpaceHealth, l10n: OrbitL10n = wikiEnL10n): WikiStatusPart? {
        if (!health.serverExecutes) return null
        fun reason(text: String, tone: WikiStatusPart.Tone) = WikiStatusPart(text, tone, WikiStatusPart.Mark.DOT, strong = true)
        when (health.systemModel?.state) {
            "worker_not_running" -> return reason(WikiHealthCopy.reasonWorker(l10n), WikiStatusPart.Tone.ERROR)
            "unconfigured" -> return reason(WikiHealthCopy.reasonUnconfigured(l10n), WikiStatusPart.Tone.ERROR)
            "auth_failed" -> return reason(WikiHealthCopy.reasonKeyRefused(l10n), WikiStatusPart.Tone.ERROR)
            "down" -> return reason(WikiHealthCopy.reasonUnreachable(l10n), WikiStatusPart.Tone.WARN)
        }
        val repo = health.repo ?: return null
        if (!health.maintenance.enabled && repo.pending <= 0) return null
        if (repoParts(health, false, l10n).isNotEmpty() && repo.reason == repo.look) return null
        return when (repo.look) {
            "runner_offline" -> reason(WikiHealthCopy.reasonRunnerOffline(l10n), WikiStatusPart.Tone.WARN)
            "runner_upgrade" -> reason(WikiHealthCopy.reasonRunnerUpgrade(l10n), WikiStatusPart.Tone.WARN)
            else -> null
        }
    }

    fun repoParts(health: WikiSpaceHealth, narrow: Boolean, l10n: OrbitL10n = wikiEnL10n): List<WikiStatusPart> {
        val repo = health.repo
        val tier = repo?.tier
        if (!health.maintenance.enabled || tier.isNullOrEmpty() || tier == "git") return emptyList()
        if (tier == "folder") {
            return listOf(if (narrow) WikiStatusPart(WikiHealthCopy.repoFolderShort(l10n), WikiStatusPart.Tone.MUTED, link = WikiStatusPart.Link.SETTINGS)
                else WikiStatusPart(WikiHealthCopy.repoFolder(l10n), WikiStatusPart.Tone.MUTED, link = WikiStatusPart.Link.SETTINGS,
                    hint = WikiHealthCopy.repoFolderHint(repo.detail, l10n)))
        }
        val wrong = tier == "wrong_repository"
        val tone = if (wrong || WikiHealthCopy.repoNeedsAttention(repo.reason)) WikiStatusPart.Tone.ERROR else WikiStatusPart.Tone.WARN
        val detail = repo.detail?.takeIf { it.isNotEmpty() }
        val said = when {
            narrow -> if (wrong) WikiHealthCopy.repoWrongShort(l10n) else WikiHealthCopy.repoPaused(l10n)
            wrong -> detail ?: WikiHealthCopy.repoWrongShort(l10n)
            else -> detail?.let { WikiHealthCopy.repoPaused(it, l10n) } ?: WikiHealthCopy.repoPaused(l10n)
        }
        val words = WikiStatusPart(said, tone, WikiStatusPart.Mark.DOT, strong = true)
        return if (narrow) listOf(words) else listOf(words, WikiStatusPart(WikiHealthCopy.repoFix(l10n), link = WikiStatusPart.Link.SETTINGS))
    }

    fun parts(health: WikiSpaceHealth, now: Instant, narrow: Boolean = false, l10n: OrbitL10n = wikiEnL10n): List<WikiStatusPart> {
        val parts = parts(health.maintenance, now, l10n)
        val repo = repoParts(health, narrow, l10n)
        val fixWord = WikiHealthCopy.repoFix(l10n)
        val isFix = { one: WikiStatusPart -> one.link != WikiStatusPart.Link.NONE && one.text == fixWord }
        val said = listOfNotNull(serverReason(health, l10n)) + repo.filterNot(isFix)
        val link = parts.indexOfFirst { it.link != WikiStatusPart.Link.NONE }
        val placed = if (link < 0) parts + said else parts.take(link) + said + parts.drop(link)
        return placed + repo.filter(isFix)
    }
}

/** The tones the Wiki's marks are drawn in (OrbitKit `WikiTone`). */
internal enum class WikiTone { OWNER, BLUE, MUTED, GREEN, AMBER, RED }
internal data class WikiAnchorMark(val word: String, val tone: WikiTone)
internal data class WikiFieldRow(val label: String, val lines: List<String>)
internal data class WikiDiffHunk(val label: String, val lines: List<Line>) {
    data class Line(val added: Boolean, val text: String)
}

internal object WikiLogic {
    const val PRINCIPLES_READ = 200

    fun principles(entries: List<WikiEntry>): List<WikiEntry> = entries.filter { it.kind == "principle" }
        .sortedBy { RelativeTime.parse(it.recordedAt) ?: Instant.MIN }

    const val PRINCIPLES_SHOWN = 3

    enum class HomeBand {
        STATE, SEARCH, PRINCIPLES, DOCUMENTS, MORE;
        fun title(l10n: OrbitL10n = wikiEnL10n): String? = if (this == PRINCIPLES) WikiCopy.principles(l10n) else null
        val title: String? get() = title(wikiEnL10n)
    }

    sealed interface HomeDocuments {
        data object Loading : HomeDocuments
        data class Categories(val categories: List<WikiDocLogic.HomeCategory>, override val start: Boolean = false) : HomeDocuments
        data class Topics(val groups: List<WikiArticleLogic.DirectoryGroup>) : HomeDocuments
        data object Start : HomeDocuments { override val start get() = true }
        val start: Boolean get() = false
        val listed: Boolean get() = this is Categories || this is Topics
    }

    fun homeDocuments(docs: WikiDocsDirectory?, articles: WikiArticleDirectory?, loading: Boolean, seen: Double?, l10n: OrbitL10n = wikiEnL10n): HomeDocuments {
        if (loading) return HomeDocuments.Loading
        if (docs != null && WikiDocLogic.readsByDocs(docs))
            return HomeDocuments.Categories(WikiDocLogic.homeCategories(docs, seen), WikiStartLogic.shown(docs.docs?.written ?: 0, 0))
        val groups = articles?.let { WikiArticleLogic.directoryGroups(it, l10n) }.orEmpty()
        return if (groups.any { it.topics.isNotEmpty() }) HomeDocuments.Topics(groups) else HomeDocuments.Start
    }

    fun homeLine(docs: WikiDocsDirectory?, articles: WikiArticleDirectory?, loading: Boolean, l10n: OrbitL10n = wikiEnL10n): String? {
        if (loading) return null
        val topics = articles?.let { WikiArticleLogic.directoryGroups(it, l10n) }.orEmpty().sumOf { it.topics.size }
        return WikiDocLogic.homeLine(if (WikiDocLogic.readsByDocs(docs)) docs else null, topics, l10n)
    }

    enum class ActivityBand {
        STATUS, REVIEW_BANNER, PLAN_BANNERS, RUNS, RECENT_DECISIONS, RECENTLY_CHANGED, AGENTS_USED;
        fun title(l10n: OrbitL10n = wikiEnL10n): String? = when (this) {
            RUNS -> WikiRunsCopy.runs(l10n)
            RECENT_DECISIONS -> WikiCopy.recentDecisions(l10n)
            RECENTLY_CHANGED -> WikiCopy.recentlyChanged(l10n)
            AGENTS_USED -> WikiCopy.agentsUsed(l10n)
            else -> null
        }
        val title: String? get() = title(wikiEnL10n)
    }

    const val disabledCode = "WIKI_DISABLED"
    fun isDisabled(error: Throwable) = error is ApiError && error.status == 404 && error.code == disabledCode
    fun shown(spaces: LoadState, disabled: Boolean) = if (spaces.hasLoaded) !disabled else spaces.lastLoadFailed

    fun shortSha(ref: String): String =
        if (ref.length == 40 && ref.all { it in '0'..'9' || it in 'a'..'f' }) ref.take(7) else ref

    fun anchorMark(state: String?, checkedRef: String?, l10n: OrbitL10n = wikiEnL10n): WikiAnchorMark? = when (state) {
        "verified" -> WikiAnchorMark(checkedRef?.let(::shortSha) ?: l10n.t(Wiki.anchorChecked), WikiTone.GREEN)
        "changed" -> WikiAnchorMark(l10n.t(Wiki.anchorChanged), WikiTone.AMBER)
        "missing" -> WikiAnchorMark(l10n.t(Wiki.anchorMissing), WikiTone.RED)
        else -> null
    }
    fun anchorStateMark(anchor: WikiAnchor, l10n: OrbitL10n = wikiEnL10n): WikiAnchorMark = when (anchor.check?.state) {
        "verified" -> WikiAnchorMark(anchor.check?.ref?.let(::shortSha) ?: l10n.t(Wiki.anchorChecked), WikiTone.GREEN)
        "changed" -> WikiAnchorMark(l10n.t(Wiki.anchorChanged), WikiTone.AMBER)
        "missing" -> WikiAnchorMark(l10n.t(Wiki.anchorMissing), WikiTone.RED)
        else -> WikiAnchorMark(l10n.t(Wiki.anchorUnchecked), WikiTone.MUTED)
    }
    fun anchorDeferred(anchor: WikiAnchor): Boolean = anchor.deferred == true && anchor.check == null
    fun anchorLabel(anchor: WikiAnchor): String {
        anchor.path?.let { path -> return anchor.symbol?.let { "$path · $it" } ?: path }
        anchor.sha?.let { return shortSha(it) }
        anchor.command?.let { return it }
        anchor.ref?.let { return it }
        return "—"
    }
    fun trustTone(trust: String?) = when (trust) {
        "owner" -> WikiTone.OWNER; "confirmed" -> WikiTone.BLUE; "auto" -> WikiTone.GREEN; "external" -> WikiTone.AMBER
        else -> WikiTone.MUTED
    }

    val kindFields = mapOf(
        "principle" to listOf("statement", "rationale"),
        "convention" to listOf("rule", "scope", "exceptions"),
        "decision" to listOf("context", "decision", "alternatives", "consequences", "decidedAt"),
        "pitfall" to listOf("trigger", "symptom", "cause", "fix", "detector"),
        "recipe" to listOf("steps", "verify"),
        "concept" to listOf("definition", "boundaries", "notToConfuseWith"),
    )
    internal val nestedFields = mapOf("trigger" to listOf("paths", "commands", "errorSignature"),
        "verify" to listOf("command", "expectedExit"), "alternatives" to listOf("option", "whyRejected"))
    private val fieldLabelKeys = mapOf(
        "statement" to Wiki.fieldStatement, "rationale" to Wiki.fieldRationale, "rule" to Wiki.fieldRule,
        "scope" to Wiki.fieldScope, "context" to Wiki.fieldContext, "decision" to Wiki.fieldDecision,
        "alternatives" to Wiki.fieldAlternatives, "consequences" to Wiki.fieldConsequences,
        "decidedAt" to Wiki.fieldDecidedAt, "symptom" to Wiki.fieldSymptom, "cause" to Wiki.fieldCause,
        "fix" to Wiki.fieldFix, "steps" to Wiki.fieldSteps, "definition" to Wiki.fieldDefinition,
        "notToConfuseWith" to Wiki.fieldNotToConfuseWith, "errorSignature" to Wiki.fieldErrorSignature,
        "expectedExit" to Wiki.fieldExpectedExit, "whyRejected" to Wiki.fieldWhyRejected,
        "title" to Wiki.fieldTitle, "summary" to Wiki.fieldSummary,
        "check" to Wiki.fieldCheck, "example" to Wiki.fieldExample, "when" to Wiki.fieldWhen,
    )

    fun fieldLabel(key: String, l10n: OrbitL10n = wikiEnL10n): String {
        fieldLabelKeys[key]?.let { return l10n.t(it) }
        if (key.isEmpty()) return key
        val out = StringBuilder(key.first().uppercase())
        key.drop(1).forEach { c -> if (c.isUpperCase()) out.append(' ').append(c.lowercaseChar()) else out.append(c) }
        return out.toString()
    }
    fun jsonbOrder(keys: Collection<String>): List<String> = keys.sortedWith { a, b ->
        val ab = a.encodeToByteArray(); val bb = b.encodeToByteArray()
        if (ab.size != bb.size) ab.size - bb.size else {
            var r = 0
            for (i in ab.indices) { val d = (ab[i].toInt() and 0xff) - (bb[i].toInt() and 0xff); if (d != 0) { r = d; break } }
            r
        }
    }
    fun fieldRows(kind: String?, fields: JsonElement?, l10n: OrbitL10n = wikiEnL10n): List<WikiFieldRow> {
        val obj = fields as? JsonObject ?: JsonObject(emptyMap())
        val keys = kind?.let { kindFields[it] } ?: jsonbOrder(obj.keys)
        return keys.flatMap { rows(it, obj[it], l10n) }
    }
    private fun rows(key: String, value: JsonElement?, l10n: OrbitL10n): List<WikiFieldRow> {
        val label = fieldLabel(key, l10n)
        if (key == "alternatives" && value is JsonArray) {
            val lines = value.mapNotNull { item ->
                val option = item["option"].text(); val why = item["whyRejected"].text()
                if (option != null && why != null) "$option — $why" else option ?: why
            }
            return if (lines.isEmpty()) emptyList() else listOf(WikiFieldRow(label, lines))
        }
        return when (value) {
            null, JsonNull -> emptyList()
            is JsonPrimitive -> when {
                value.isString -> if (value.content.isBlank()) emptyList() else listOf(WikiFieldRow(label, listOf(value.content)))
                value.booleanOrNull != null -> emptyList()
                else -> listOf(WikiFieldRow(label, scalarLines(value, l10n = l10n)))
            }
            else -> scalarLines(value, key, l10n).let { if (it.isEmpty()) emptyList() else listOf(WikiFieldRow(label, it)) }
        }
    }
    private fun scalarLines(value: JsonElement, parent: String? = null, l10n: OrbitL10n = wikiEnL10n): List<String> = when (value) {
        is JsonPrimitive -> when {
            value is JsonNull -> emptyList()
            value.isString -> if (value.content.isBlank()) emptyList() else listOf(value.content)
            value.booleanOrNull != null -> emptyList()
            value.longOrNull != null -> listOf(value.longOrNull.toString())
            else -> value.doubleOrNull?.let { d -> listOf(if (d == Math.rint(d) && Math.abs(d) < 1e15) d.toLong().toString() else d.toString()) }.orEmpty()
        }
        is JsonArray -> value.flatMap { scalarLines(it, parent, l10n) }
        is JsonObject -> {
            val known = parent?.let { nestedFields[it] }.orEmpty()
            val keys = known.filter { value[it] != null } + jsonbOrder(value.keys.filter { it !in known })
            keys.flatMap { key -> scalarLines(value.getValue(key), key, l10n).map { "${fieldLabel(key, l10n)}: $it" } }
        }
    }
    fun changesDiff(before: JsonElement?, changes: JsonElement?, l10n: OrbitL10n = wikiEnL10n): List<WikiDiffHunk> {
        val changed = changes as? JsonObject ?: return emptyList()
        val old = before as? JsonObject ?: JsonObject(emptyMap())
        return jsonbOrder(changed.keys).mapNotNull { key ->
            val after = scalarLines(changed.getValue(key), key, l10n)
            val was = old[key]?.let { scalarLines(it, key, l10n) }.orEmpty()
            if (after.isEmpty() && was.isEmpty()) null
            else WikiDiffHunk(fieldLabel(key, l10n), was.map { WikiDiffHunk.Line(false, it) } + after.map { WikiDiffHunk.Line(true, it) })
        }
    }

    fun entries(entries: List<WikiEntry>, kind: String) = entries.filter { it.kind == kind }.sortedWith(::changedFirst)
    fun changedFirst(a: WikiEntry, b: WikiEntry): Int {
        val at = RelativeTime.parse(a.validFrom) ?: Instant.MIN; val bt = RelativeTime.parse(b.validFrom) ?: Instant.MIN
        return if (at != bt) bt.compareTo(at) else b.id.compareTo(a.id)
    }
    fun changeVerb(item: WikiTimelineItem, l10n: OrbitL10n = wikiEnL10n, reader: TeamAccounts.Reader? = null): String {
        val name = reader?.decidedBy(item.authorUserId, l10n)
        fun byPerson(byYou: String, byMember: String) = if (name != null) l10n.t(byMember, mapOf("name" to name)) else l10n.t(byYou)
        if (item.decision == "accepted") return WikiCopy.historyConfirmedBy(l10n, name)
        if (item.decision == "edited") return byPerson(Wiki.changeEditedByYou, Wiki.changeEditedByMember)
        return when (item.op) {
            "retire" -> l10n.t(Wiki.changeRetired); "supersede" -> l10n.t(Wiki.changeSuperseded)
            "reinforce" -> l10n.t(Wiki.changeReinforced); "challenge" -> l10n.t(Wiki.changeChallenged)
            "add" -> if (item.origin == "owner") byPerson(Wiki.changeAddedByYou, Wiki.changeAddedByMember) else if (item.appliedByMode != null) l10n.t(Wiki.changeAdded) else l10n.t(Wiki.changeProposed)
            else -> if (item.origin == "owner") byPerson(Wiki.changeAmendedByYou, Wiki.changeAmendedByMember) else l10n.t(Wiki.changeAmended)
        }
    }
    fun changeNote(item: WikiTimelineItem, l10n: OrbitL10n = wikiEnL10n): String? {
        if (item.op == "retire") return item.supersededByTitle?.let { l10n.t(Wiki.changeReplacedBy, mapOf("title" to it)) } ?: item.reason
        if (item.op == "supersede") item.supersededByTitle?.let { return l10n.t(Wiki.changeReplaces, mapOf("title" to it)) }
        return null
    }
    fun sourceWord(kind: String?, l10n: OrbitL10n = wikiEnL10n) = when (kind) {
        "turn" -> l10n.t(Wiki.sourceTurn); "event" -> l10n.t(Wiki.sourceEvent)
        "tool_call" -> l10n.t(Wiki.sourceToolCall); "task" -> l10n.t(Wiki.fnKindTask)
        "task_comment" -> l10n.t(Wiki.sourceTaskComment); "approval" -> l10n.t(Wiki.fnKindApproval)
        "evidence" -> l10n.t(Wiki.evidenceLabel); "owner_decision" -> l10n.t(Wiki.sourceYourDecision)
        "merge_receipt" -> l10n.t(Wiki.sourceMergeReceipt); "criterion" -> l10n.t(Wiki.sourceCriterion)
        "commit" -> l10n.t(Wiki.sourceCommit); "note" -> l10n.t(Wiki.fnKindNote); "url" -> "url"; else -> ""
    }
    fun sourceRef(source: WikiSource): String {
        source.locator["path"].text()?.let { return it }
        source.locator["url"].text()?.let { return it }
        return shortSha(source.ref ?: "")
    }

    enum class ReviewTab {
        ALL, ADD, AMEND, RETIRE;
        fun title(l10n: OrbitL10n = wikiEnL10n): String = when (this) {
            ALL -> WikiCopy.tabAll(l10n); ADD -> WikiCopy.tabAdd(l10n); AMEND -> WikiCopy.tabAmend(l10n); RETIRE -> WikiCopy.tabRetire(l10n)
        }
        val title: String get() = title(wikiEnL10n)
        fun holds(op: String?) = when (this) { ALL -> true; ADD -> op == "add"; AMEND -> op == "amend" || op == "supersede"; RETIRE -> op == "retire" }
    }
    data class ReviewCard(val changeset: WikiChangeset, val op: WikiChangesetOp) { val id get() = "${changeset.id}:${op.seq ?: 0}" }

    fun reviewCards(changesets: List<WikiChangeset>): List<ReviewCard> = changesets.flatMap { changeset ->
        changeset.ops.orEmpty().filter { it.decision == "pending" }.sortedBy { it.seq ?: 0 }.map { ReviewCard(changeset, it) }
    }
    fun oldestProposal(cards: List<ReviewCard>): String? = cards.mapNotNull { card ->
        card.changeset.createdAt?.let { at -> RelativeTime.parse(at)?.let { at to it } } }.minByOrNull { it.second }?.first
    fun decidedToast(op: String?, action: String, l10n: OrbitL10n = wikiEnL10n): String = when (action) {
        "edit" -> WikiCopy.decidedEdited(l10n); "reconfirm" -> WikiCopy.decidedKept(l10n); "amend" -> WikiCopy.decidedAmended(l10n)
        "retire" -> WikiCopy.retired(l10n)
        "reject" -> if (op == "retire") WikiCopy.decidedKept(l10n) else WikiCopy.rejected(l10n)
        else -> if (op == "retire") WikiCopy.retired(l10n) else WikiCopy.decidedAccepted(l10n)
    }
    fun recordedDecision(answer: JsonElement?, opId: String): String? = (answer as? JsonObject)?.get("ops")?.let { it as? JsonArray }
        ?.filterIsInstance<JsonObject>()?.firstOrNull { sameWikiId(it["id"].text(), opId) }?.get("decision").text()
    fun decisionRefusal(decision: String?, op: String?, action: String, l10n: OrbitL10n = wikiEnL10n): String? = when (decision) {
        "conflict" -> if (op == "challenge") WikiCopy.inactiveRefused(l10n) else WikiCopy.conflictRefused(l10n)
        "withdrawn" -> if (op == "challenge" && action == "retire") null else WikiCopy.withdrawnRefused(l10n)
        else -> null
    }
    fun cardTitle(card: ReviewCard, entry: WikiEntry?, l10n: OrbitL10n = wikiEnL10n) = knownTitle(card, entry) ?: WikiCopy.entryWord(l10n)
    fun knownTitle(card: ReviewCard, entry: WikiEntry?): String? {
        card.op.payload["entry"]["title"].text()?.let { return it }
        entry?.title?.takeIf { it.isNotEmpty() }?.let { return it }
        return card.op.entryTitle?.takeIf { it.isNotEmpty() }
    }
    fun reviewAnchorLines(draft: JsonElement?, fallback: List<WikiAnchor>?): List<String> {
        fun line(path: String?, symbol: String?, sha: String?, command: String?, ref: String?): String? =
            if (path != null) symbol?.let { "$path · $it" } ?: path else sha ?: command ?: ref
        val anchors = draft["anchors"]
        if (anchors is JsonArray) return anchors.mapNotNull {
            line(it["path"].text(), it["symbol"].text(), it["sha"].text(), it["command"].text(), it["ref"].text())
        }
        return fallback.orEmpty().mapNotNull { line(it.path, it.symbol, it.sha, it.command, it.ref) }
    }
    val anchorInputKeys = setOf("type", "path", "symbol", "regionSha256", "sha", "criterionId", "semanticHash",
        "contentHash", "command", "expectedExit", "ref")
    fun anchorInput(anchor: JsonElement): JsonElement =
        if (anchor is JsonObject) JsonObject(anchor.filterKeys { it in anchorInputKeys }) else anchor
    fun cardKind(card: ReviewCard, entry: WikiEntry?): String? = card.op.payload["entry"]["kind"].text() ?: entry?.kind
    fun amendable(card: ReviewCard, entry: WikiEntry?): Boolean = cardKind(card, entry) != "decision"
    fun cardChip(op: String?, l10n: OrbitL10n = wikiEnL10n): String =
        if (op == "supersede") WikiCopy.opLabel("amend", l10n) else WikiCopy.opLabel(op, l10n)
    fun proposedBy(changeset: WikiChangeset, l10n: OrbitL10n = wikiEnL10n): String {
        if (changeset.sessionId != null) {
            val rationale = changeset.rationale?.trim()
            if (rationale.isNullOrEmpty()) return l10n.t(Wiki.proposedBySession)
            val breaks = java.text.BreakIterator.getCharacterInstance().apply { setText(rationale) }
            var characters = 0; var cut = 0
            while (breaks.next() != java.text.BreakIterator.DONE) { characters++; if (characters == 47) cut = breaks.current() }
            return if (characters > 48) rationale.substring(0, cut) + "…" else rationale
        }
        return if (changeset.origin == "owner") l10n.t(Wiki.proposedByYou) else WikiCopy.historyMaintenance(l10n)
    }
    fun proposingSessions(cards: List<ReviewCard>) = cards.mapNotNull { it.changeset.sessionId }.toSet().size
    fun cards(cards: List<ReviewCard>, tab: ReviewTab) = cards.filter { tab.holds(it.op.op) }
    fun tabLabel(tab: ReviewTab, all: List<ReviewCard>, l10n: OrbitL10n = wikiEnL10n) = "${tab.title(l10n)} ${cards(all, tab).size}"
    fun clampedIndex(index: Int, count: Int): Int? = if (count <= 0) null else minOf(maxOf(0, index), count - 1)
}

internal data class WikiHomeContent(val space: WikiSpace, val spaces: List<WikiSpace>, val entries: List<WikiEntry>,
    val timeline: List<WikiTimelineItem>, val runs: List<WikiChangesetView> = emptyList(), val health: WikiSpaceHealth? = null,
    val decisionEntries: List<WikiEntry> = emptyList()) {
    val recentDecisions: List<WikiEntry> get() = WikiLogic.entries(decisionEntries, "decision").take(RECENT_DECISIONS)
    val recentRows: List<WikiModeLogic.RecentRow> get() = WikiModeLogic.recentRows(timeline).take(5)
    val recentRunIds: List<String> get() = recentRows.mapNotNull { (it as? WikiModeLogic.RecentRow.Run)?.changesetId }
    fun newRows(seen: Double): Int = recentRows.count { WikiSeenLog.isNew(time(it), seen) }
    fun run(id: String) = runs.firstOrNull { sameWikiId(it.id, id) }
    val mostUsed: List<WikiUsageEntry> get() = space.usage?.entries.orEmpty().filter { (it.total ?: 0) > 0 }.take(3)
    val usedThisWeek: Boolean get() = space.usage?.entries.orEmpty().any { (it.total ?: 0) > 0 }
    fun statusParts(now: Instant, l10n: OrbitL10n = wikiEnL10n): List<WikiStatusPart> {
        val count = health?.entries ?: entries.size
        val parts = mutableListOf(WikiStatusPart(WikiArticleCopy.entryCount(count, l10n)))
        space.rootCommitSha?.takeIf { it.isNotEmpty() }?.let { parts += WikiStatusPart(WikiCopy.anchorsVerified(it.take(7), "", l10n)) }
        health?.let { parts += WikiHealthLogic.parts(it, now, narrow = true, l10n = l10n) }
        return parts
    }
    fun statusLine(now: Instant, l10n: OrbitL10n = wikiEnL10n) = WikiHealthLogic.text(statusParts(now, l10n))

    companion object {
        const val RECENT_DECISIONS = 4
        fun time(row: WikiModeLogic.RecentRow): String? = when (row) {
            is WikiModeLogic.RecentRow.Op -> row.item.at
            is WikiModeLogic.RecentRow.Run -> row.at
        }
    }
}

internal object WikiModeLogic {
    enum class SettingsSection {
        REVIEW_MODE, WORKSPACES, MAINTENANCE, TRASH;
        fun title(l10n: OrbitL10n = wikiEnL10n): String = when (this) {
            REVIEW_MODE -> WikiModeCopy.reviewMode(l10n)
            WORKSPACES -> WikiModeCopy.workspaces(l10n)
            MAINTENANCE -> WikiModeCopy.maintenance(l10n)
            TRASH -> WikiModeCopy.dangerZone(l10n)
        }
        val title: String get() = title(wikiEnL10n)
    }
    val modes = listOf("manual", "tiered", "automatic")
    const val defaultMode = "automatic"
    fun mode(settings: WikiSpaceSettings?): String = settings?.reviewMode?.takeIf { it in modes } ?: "manual"
    fun modeFallback(settings: WikiSpaceSettings?, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = wikiEnL10n): String? {
        val mode = mode(settings)
        val on = settings?.reviewModeChangedAt?.let { monthDay(it, zone, l10n) }
        return when {
            settings?.reviewModeChangedBy == "verification" && mode == "tiered" ->
                if (on != null) l10n.t(Wiki.modeFallbackVerificationOn, mapOf("day" to on))
                else l10n.t(Wiki.modeFallbackVerification)
            settings?.reviewModeChangedBy == "spot_checks" && mode == "manual" ->
                if (on != null) l10n.t(Wiki.modeFallbackSpotChecksOn, mapOf("day" to on))
                else l10n.t(Wiki.modeFallbackSpotChecks)
            else -> null
        }
    }
    private val months = listOf("Jan", "Feb", "Mar", "Apr", "May", "Jun", "Jul", "Aug", "Sep", "Oct", "Nov", "Dec")
    fun monthDay(iso: String, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = wikiEnL10n): String? {
        val instant = RelativeTime.parse(iso) ?: return null
        val at = instant.atZone(zone)
        if (l10n.language == UiLanguage.ZH_HANS) {
            return "${at.monthValue}/${at.dayOfMonth}"
        }
        return "${months[at.monthValue - 1]} ${at.dayOfMonth}"
    }
    /** A day with its year, as Trash dates its rows: `Nov 7, 2026`. */
    fun monthDayYear(iso: String, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = wikiEnL10n): String? {
        val instant = RelativeTime.parse(iso) ?: return null
        if (l10n.language == UiLanguage.ZH_HANS) {
            return l10n.formatDate(Date.from(instant), TimeZone.getTimeZone(zone))
        }
        val at = instant.atZone(zone)
        return "${months[at.monthValue - 1]} ${at.dayOfMonth}, ${at.year}"
    }
    fun runWhen(iso: String, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = wikiEnL10n): String {
        val instant = RelativeTime.parse(iso) ?: return ""
        val at = instant.atZone(zone)
        val md = monthDay(iso, zone, l10n) ?: "${months[at.monthValue - 1]} ${at.dayOfMonth}"
        return "$md, ${String.format(java.util.Locale.ROOT, "%02d:%02d", at.hour, at.minute)}"
    }
    fun workspaceLabel(name: String?, runner: String?): String {
        val named = name?.takeIf { it.isNotEmpty() } ?: "—"
        return if (runner.isNullOrEmpty()) named else "$named · $runner"
    }
    enum class LookbackChoice { NOW, DAYS, ALL }
    fun lookbackChoice(days: Int?) = when { days == null -> LookbackChoice.ALL; days == 0 -> LookbackChoice.NOW; else -> LookbackChoice.DAYS }
    fun lookbackDays(choice: LookbackChoice, days: Int): Int? = when (choice) { LookbackChoice.NOW -> 0; LookbackChoice.DAYS -> days; LookbackChoice.ALL -> null }
    fun lookbackDaysOffered(days: Int?) = if (days != null && days > 0) days else WikiMaintenanceSettings.default.lookbackDays!!

    fun answerable(status: String?, trust: String?) = status == "active" && (trust == "auto" || trust == "unreviewed")
    fun canConfirm(status: String?, trust: String?) = answerable(status, trust) && trust == "unreviewed"
    data class Banner(val tone: WikiTone, val lead: String, val text: String)
    fun banner(status: String?, trust: String?, tainted: Boolean, l10n: OrbitL10n = wikiEnL10n): Banner? {
        if (!answerable(status, trust)) return null
        if (tainted) return Banner(WikiTone.AMBER, WikiCopy.webDerived(l10n), WikiModeCopy.bannerWebDerived(l10n))
        if (trust == "auto") return Banner(WikiTone.GREEN, WikiCopy.trustLabel("auto", l10n), WikiModeCopy.bannerAuto(l10n))
        return Banner(WikiTone.MUTED, WikiCopy.trustLabel("unreviewed", l10n), WikiModeCopy.bannerUnreviewed(l10n))
    }
    fun whereUsedNote(status: String?, trust: String?, l10n: OrbitL10n = wikiEnL10n) =
        if (status == "active" && trust == "unreviewed") WikiModeCopy.notSentUnreviewed(l10n) else null
    fun checkedLine(verdict: String?, model: String?, tainted: Boolean, who: String?, `when`: String?, evidence: String? = null, l10n: OrbitL10n = wikiEnL10n): String {
        val parts = mutableListOf<String>()
        if (verdict != null && model != null) {
            parts += l10n.t(Wiki.checkedBy, mapOf("model" to model, "verdict" to WikiModeCopy.verdictWord(verdict, l10n)))
            if (tainted || evidenceCaps(evidence)) parts += WikiModeCopy.cappedAtUnreviewed(l10n)
        }
        if (who != null) parts += `when`?.let { "$who, $it" } ?: who
        return parts.joinToString(" · ")
    }

    fun opApplied(op: WikiChangesetOp): Boolean {
        if (op.decision == "auto_applied") return true
        if (op.appliedByMode == null) return false
        return (op.decision == "pending" && op.spotCheck == true) || op.decision == "accepted" || op.decision == "edited"
    }
    fun isRun(appliedByMode: String?) = appliedByMode != null
    data class RunRow(val op: WikiChangesetOp, val entryId: String?, val title: String, val summary: String, val trust: String?)
    data class RunSummary(val applied: Int = 0, val auto: Int = 0, val unreviewed: Int = 0, val rejectedByCheck: Int = 0,
        val toReview: Int = 0, val added: List<RunRow> = emptyList(), val amended: List<RunRow> = emptyList(),
        val reinforced: List<RunRow> = emptyList(), val revertible: Boolean = false, val revertAdds: Int = 0, val revertAmends: Int = 0,
        val revertRetires: Int = 0, val revertSupersedes: Int = 0) {
        val revertTotal get() = revertAdds + revertAmends + revertRetires + revertSupersedes
    }
    fun runSummary(run: WikiChangesetView): RunSummary {
        val byId = run.entries.associateBy { wikiKey(it.id) }
        val added = mutableListOf<RunRow>(); val amended = mutableListOf<RunRow>(); val reinforced = mutableListOf<RunRow>()
        run.changeset.ops.orEmpty().sortedBy { it.seq ?: 0 }.forEach { op ->
            if (!opApplied(op)) return@forEach
            val row = runRow(op, byId)
            when (op.op) { "add" -> added += row; "amend" -> amended += row; "reinforce" -> reinforced += row }
        }
        return RunSummary(run.counts.applied, run.counts.auto, run.counts.unreviewed, run.counts.rejectedByCheck, run.counts.toReview,
            added, amended, reinforced, run.revertible, run.revert?.adds ?: 0, run.revert?.amends ?: 0,
            run.revert?.retires ?: 0, run.revert?.supersedes ?: 0)
    }
    private fun evidenceCaps(evidence: String?) = evidence == "second_hand" || evidence == "unreadable"
    private fun runRow(op: WikiChangesetOp, entries: Map<String, WikiEntry>): RunRow {
        val entryId = if (op.op == "add" || op.op == "supersede") op.resultEntryId ?: op.entryId else op.entryId
        val entry = entryId?.let { entries[wikiKey(it)] }
        val draft = op.payload["entry"] ?: op.payload["changes"]
        val verdictTrust = when (op.verification?.verdict) { "supported" -> "auto"; "partial" -> "unreviewed"; else -> null }
        val trust = if (entry != null) (if (entry.status == "active") entry.trust else null)
            else if ((op.tainted == true || evidenceCaps(op.verification?.evidence)) && verdictTrust != null) "unreviewed" else verdictTrust
        return RunRow(op, entryId, entry?.title ?: draft["title"].text() ?: "—", entry?.summary ?: draft["summary"].text() ?: "", trust)
    }
    fun runCounts(summary: RunSummary, l10n: OrbitL10n = wikiEnL10n): List<String> = buildList {
        if (summary.auto > 0) add("${summary.auto} ${WikiCopy.trustLabel("auto", l10n)}")
        if (summary.unreviewed > 0) add("${summary.unreviewed} ${WikiCopy.trustLabel("unreviewed", l10n)}")
        if (summary.rejectedByCheck > 0) add(WikiModeCopy.rejectedByCheck(summary.rejectedByCheck, l10n))
        if (summary.toReview > 0) add(WikiModeCopy.toReview(summary.toReview, l10n))
    }
    fun revertBody(summary: RunSummary, l10n: OrbitL10n = wikiEnL10n): String {
        val total = summary.revertTotal
        val clauses = mutableListOf<String>()
        if (summary.revertAdds > 0) clauses += l10n.t(Wiki.revertClauseAdded, mapOf("count" to summary.revertAdds))
        if (summary.revertAmends > 0) clauses += l10n.t(Wiki.revertClauseAmended, mapOf("count" to summary.revertAmends))
        if (summary.revertRetires > 0) clauses += l10n.t(Wiki.revertClauseRetired, mapOf("count" to summary.revertRetires))
        if (summary.revertSupersedes > 0) clauses += l10n.t(Wiki.revertClauseSuperseded, mapOf("count" to summary.revertSupersedes))
        val joined = when {
            clauses.isEmpty() -> ""
            clauses.size == 1 -> clauses[0]
            else -> l10n.t(Wiki.listJoinAnd, mapOf("head" to clauses.dropLast(1).joinToString(", "), "tail" to clauses.last()))
        }
        val onlyRestored = (summary.revertRetires > 0 || summary.revertSupersedes > 0) && summary.revertAdds == 0 && summary.revertAmends == 0
        if (clauses.isEmpty()) return l10n.t(Wiki.revertBodySimple, mapOf("count" to total))
        if (onlyRestored) return l10n.t(Wiki.revertBodyRestored, mapOf("count" to total, "clauses" to joined))
        return l10n.t(Wiki.revertBodyStandard, mapOf("count" to total, "clauses" to joined))
    }

    sealed interface RecentRow {
        val id: String
        data class Op(val item: WikiTimelineItem) : RecentRow { override val id get() = "op:${item.opId}" }
        data class Run(val changesetId: String, val origin: String?, val at: String?, val items: List<WikiTimelineItem>) : RecentRow {
            override val id get() = "run:${wikiKey(changesetId)}"
        }
    }
    fun recentRows(items: List<WikiTimelineItem>): List<RecentRow> {
        val rows = mutableListOf<RecentRow>(); val at = mutableMapOf<String, Int>()
        items.forEach { item ->
            val changesetId = item.changesetId
            if (changesetId == null || !isRun(item.changesetAppliedByMode)) { rows += RecentRow.Op(item); return@forEach }
            val key = wikiKey(changesetId)
            val index = at[key]
            val held = index?.let { rows[it] as? RecentRow.Run }
            if (held != null) { rows[index] = held.copy(items = held.items + item); return@forEach }
            at[key] = rows.size
            rows += RecentRow.Run(changesetId, item.origin, item.at, listOf(item))
        }
        return rows
    }

    data class BrokenAnchor(val state: String, val label: String)
    fun brokenAnchors(anchors: List<WikiAnchor>?, l10n: OrbitL10n = wikiEnL10n): List<BrokenAnchor> = anchors.orEmpty().mapNotNull { anchor ->
        val state = anchor.check?.state
        if (state == "changed" || state == "missing") BrokenAnchor(state, anchorWords(anchor, l10n)) else null
    }
    fun anchorWords(anchor: WikiAnchor, l10n: OrbitL10n = wikiEnL10n): String = when (anchor.type) {
        "path" -> l10n.t(Wiki.anchorPath, mapOf("path" to (anchor.path ?: "")))
        "symbol" -> l10n.t(Wiki.anchorSymbolIn, mapOf("symbol" to (anchor.symbol ?: ""), "path" to (anchor.path ?: "")))
        "commit" -> l10n.t(Wiki.anchorCommit, mapOf("sha" to WikiLogic.shortSha(anchor.sha ?: "")))
        else -> l10n.t(Wiki.anchorUnknown, mapOf("type" to (anchor.type?.takeIf { it in setOf("criterion", "merge_evidence", "command", "record") } ?: "unknown")))
    }
    fun challengeRef(anchors: List<WikiAnchor>?): String? = anchors.orEmpty().mapNotNull { it.check }
        .filter { it.state == "changed" || it.state == "missing" }.sortedByDescending { it.at ?: "" }.firstOrNull()?.ref
}
