package io.orbitd.android.management

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.net.ApiError
import kotlinx.serialization.json.Json
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import java.time.Instant
import java.util.Locale

/** One row of `GET tasks/model-routing/report/subagents`' subagents (shared SubagentReportGroup): the SubAgent runs routed at one
 *  tier onto one provider and model. [tier] is S, M, L or XL, `named` or `not-routed`. */
internal data class SubagentReportGroup(val tier: String, val provider: String?, val providerLabel: String?, val model: String?,
                                        val modelLabel: String?, val runs: Int, val workflowCalls: Int, val ended: Int, val done: Int,
                                        val costUsd: Double, val movedOn: Int, val noSize: Int)

/** How one model's runs went, summed over the report rows that picked it (web RunFigures). */
internal data class RunFigures(val runs: Int, val ended: Int, val done: Int, val costUsd: Double, val movedOn: Int)

/** One tier a model was routed at: its runs there, and whether that tier is one the model is set to now (web TierRuns). */
internal data class TierRuns(val tier: String, val figures: RunFigures, val outside: Boolean) {
    val runs get() = figures.runs
}

/** What a model's or an account's figures are read from: Ran at, Runs, Done, Cost and the outside-tier flag. */
internal sealed interface RoutingRuns {
    val figures: RunFigures
    /** The tiers its runs were routed at, S to XL; empty for named or unrouted runs. */
    val tiers: List<TierRuns>
    /** Of its runs, those routed at a tier it is not set to now. */
    val outsideRuns: Int
    val runs get() = figures.runs
}

/** One account of a model in the Models list (web RoutingModelRow): a provider's model as the tier list names it (null when the list
 *  no longer has it), with the runs routing gave it in the period. */
internal data class RoutingModelRow(val key: String, val provider: SubagentProvider?, val model: SubagentTierModel?, val modelLabel: String,
                                    val providerLabel: String?, override val figures: RunFigures, override val tiers: List<TierRuns>,
                                    override val outsideRuns: Int) : RoutingRuns

/** One model in a section (web RoutingModelBlock): its accounts, the providers listing it by the tier list's identity, most runs
 *  first, and their runs summed. One account's model draws as a single row; several open, closed at first, to a row per account. A
 *  tier is outside when any account ran there outside its own tiers. */
internal data class RoutingModelBlock(val key: String, val modelLabel: String, val accounts: List<RoutingModelRow>,
                                      override val figures: RunFigures, override val tiers: List<TierRuns>,
                                      override val outsideRuns: Int) : RoutingRuns {
    /** The account, when there is only one. */
    val single: RoutingModelRow? get() = accounts.singleOrNull()
    /** The Quality the model shows: its first listed account's, pooled by the server over every account. */
    val quality: SubagentQuality? get() = accounts.firstNotNullOfOrNull { it.model }?.quality
}

/** The Models list's models, in its sections (web RoutingSections). Routed by tier lists every model with a tier and every model
 *  routed at one, by name; a model's accounts with no tier and no runs are listed with it there rather than folded away. */
internal data class RoutingSections(val tiered: List<RoutingModelBlock>, val named: List<RoutingModelBlock>,
                                    val notRouted: List<RoutingModelBlock>, val idle: List<RoutingModelBlock>)

/** The report's period (web REPORT_PERIODS): Last 30 days unless another is picked. */
internal enum class ReportPeriod(val labelKey: String, val days: Int?) {
    WEEK(Settings.modelRoutingPeriod7d, 7),
    MONTH(Settings.modelRoutingPeriod30d, 30),
    ALL(Settings.modelRoutingPeriodAll, null);

    val label: String get() = label(OrbitL10n(UiLanguage.EN))
    fun label(l10n: OrbitL10n): String = l10n.t(labelKey)

    companion object { val DEFAULT = MONTH }
}

/** What a model row's Ran at says: the tiers its runs were routed at, or a word for runs routing picked no tier for. */
internal enum class RanAt { TIERS, NAMED, NOT_ROUTED }

/**
 * Settings → Providers → Model routing (web `ModelRoutingPage.tsx`, its words and figures from `lib/routingReport.ts` and
 * `lib/subagentTiers.ts`): the account's routing switches, then every model with its tier beside how its SubAgent runs went.
 */
internal object ModelRouting {
    private val EN = OrbitL10n(UiLanguage.EN)

    val TITLE: String get() = EN.t(Settings.pageModelRouting)
    val DESCRIPTION: String get() = EN.t(Settings.modelRoutingDescription)
    val ROUTING: String get() = EN.t(Settings.modelRoutingSectionRouting)
    val MODELS: String get() = EN.t(Settings.modelRoutingSectionModels)
    val PERIOD: String get() = EN.t(Settings.modelRoutingPeriod)
    val ROUTED_BY_TIER: String get() = EN.t(Settings.modelRoutingRoutedByTier)
    val CALLED_BY_NAME: String get() = EN.t(Settings.modelRoutingCalledByName)
    val CALLED_BY_NAME_NOTE: String get() = EN.t(Settings.modelRoutingCalledByNameNote)
    val NOT_ROUTED: String get() = EN.t(Settings.modelRoutingNotRouted)
    val NAMED: String get() = EN.t(Settings.modelRoutingNamed)
    val NO_RUNS: String get() = EN.t(Settings.modelRoutingNoRuns)
    val RAN_AT: String get() = EN.t(Settings.modelRoutingColRanAt)
    val RUNS: String get() = EN.t(Settings.modelRoutingColRuns)
    val DONE: String get() = EN.t(Settings.modelRoutingColDone)
    val COST: String get() = EN.t(Settings.modelRoutingColCost)
    val RETRY: String get() = EN.t(Common.retry)
    val SUBAGENTS_FOOT: String get() = EN.t(Settings.modelRoutingSubagentsFoot)
    /** The tiers in order; a tier the model is not set to now is marked with this as well as the flag colour. */
    const val OUTSIDE_MARK = "⚑"
    private const val DAY_MS = 86_400_000L

    fun loadFailed(message: String, l10n: OrbitL10n = EN) = l10n.t(Settings.modelRoutingLoadFailed, mapOf("reason" to message))

    /** An error's words as the page says them: the server's own sentence where it sent one. */
    fun errorMessage(e: Exception): String = when (e) {
        is ApiError -> e.messages.joinToString("; ").ifBlank { e.message.orEmpty() }
        else -> e.message ?: "Could not reach the server"
    }

    /** Where the period starts, as the report's `since`: none for All time (web reportSince). */
    fun since(period: ReportPeriod, nowMs: Long): String? = period.days?.let { Instant.ofEpochMilli(nowMs - it * DAY_MS).toString() }

    /** The period in a sentence's words: `in the last 30 days`, or `yet` for All time (web periodPhrase). */
    fun periodPhrase(period: ReportPeriod) = period.days?.let { "in the last $it days" } ?: "yet"

    fun noneRan(period: ReportPeriod, l10n: OrbitL10n = EN) = l10n.t(
        when (period) {
            ReportPeriod.WEEK -> Settings.modelRoutingNoSubagents7d
            ReportPeriod.MONTH -> Settings.modelRoutingNoSubagents30d
            ReportPeriod.ALL -> Settings.modelRoutingNoSubagentsAll
        },
    )

    fun plural(count: Int, word: String) = "$count $word${if (count == 1) "" else "s"}"

    fun costText(usd: Double): String = String.format(Locale.US, "$%.2f", usd)

    /** [part] of [whole] as a whole percentage; null when there is no whole (web percent, which rounds half up). */
    fun percent(part: Int, whole: Int): Int? = if (whole > 0) Math.round(part.toDouble() / whole * 100).toInt() else null

    /** Beside a model's name: its provider when it has one account, else how many. */
    fun accountsText(block: RoutingModelBlock, l10n: OrbitL10n = EN) =
        block.single?.let { it.providerLabel ?: "—" } ?: l10n.t(Settings.modelRoutingAccountsCount, mapOf("count" to block.accounts.size))

    /** A model's Tier, its accounts' when they all agree, else Varies; `—` for an account the list no longer has. */
    fun blockTierText(block: RoutingModelBlock, l10n: OrbitL10n = EN) =
        block.accounts.map { account -> account.model?.let { Subagents.modelTierText(it, l10n) } ?: "—" }.distinct().singleOrNull()
            ?: l10n.t(Settings.subagentsVaries)

    /** A model's Price, its accounts' when they all agree, else Varies; `—` for an account the list no longer has. */
    fun blockPriceText(block: RoutingModelBlock, l10n: OrbitL10n = EN) = block.accounts.map { account ->
        val provider = account.provider
        val model = account.model
        if (provider != null && model != null) Subagents.priceText(model, provider.billing, l10n) else "—"
    }.distinct().singleOrNull() ?: l10n.t(Settings.subagentsVaries)

    /** The Done cell: `75%`, or `—` with no ended runs. */
    fun doneText(row: RoutingRuns) = percent(row.figures.done, row.figures.ended)?.let { "$it%" } ?: "—"

    /** The Cost cell: `$0.42`, or `—` with no runs. */
    fun costCell(row: RoutingRuns) = if (row.runs == 0) "—" else costText(row.figures.costUsd)

    /** The Ran at cell, as segments: each tier routed at with its runs (`S 3`) and whether it is outside the model's tiers; or one
     *  word — Named, Not routed, No runs. */
    fun ranAtSegments(row: RoutingRuns, ranAt: RanAt, l10n: OrbitL10n = EN): List<Pair<String, Boolean>> = when {
        ranAt == RanAt.NAMED -> listOf(l10n.t(Settings.modelRoutingNamed) to false)
        ranAt == RanAt.NOT_ROUTED -> listOf(l10n.t(Settings.modelRoutingNotRouted) to false)
        row.runs == 0 -> listOf(l10n.t(Settings.modelRoutingNoRuns) to false)
        else -> row.tiers.map { "${it.tier} ${it.runs}" + (if (it.outside) " $OUTSIDE_MARK" else "") to it.outside }
    }

    /** The Ran at cell in one line: `S 3 · L 1 ⚑`. */
    fun ranAtText(row: RoutingRuns, ranAt: RanAt, l10n: OrbitL10n = EN) = ranAtSegments(row, ranAt, l10n).joinToString(" · ") { it.first }

    /** What a screen reader says for Ran at: the web bar's label, `Ran at S 3, L 1 (outside its tier)`. */
    fun ranAtDescription(row: RoutingRuns, ranAt: RanAt, l10n: OrbitL10n = EN) =
        if (ranAt != RanAt.TIERS || row.runs == 0) l10n.t(Settings.modelRoutingBarAriaLabel, mapOf("label" to ranAtText(row, ranAt, l10n)))
        else l10n.t(
            Settings.modelRoutingBarAriaLabel,
            mapOf(
                "label" to row.tiers.joinToString(", ") {
                    if (it.outside) l10n.t(Settings.modelRoutingBarSegmentOutside, mapOf("tier" to it.tier, "runs" to it.runs))
                    else "${it.tier} ${it.runs}"
                },
            ),
        )

    /** What a screen reader says for a row's figures: Ran at as [ranAtDescription] says it, then Runs, Done and Cost. */
    fun figuresDescription(row: RoutingRuns, ranAt: RanAt, l10n: OrbitL10n = EN) = l10n.t(
        Settings.modelRoutingFiguresA11y,
        mapOf(
            "ranAt" to ranAtDescription(row, ranAt, l10n),
            "runs" to row.runs,
            "done" to doneText(row),
            "cost" to costCell(row),
        ),
    )

    /** The line under a routed model's name when some of its runs were outside its tiers; null when none were. One account's model
     *  says what its account does; several say how many runs, each account its own when opened. */
    fun flag(block: RoutingModelBlock, l10n: OrbitL10n = EN): String? {
        if (block.outsideRuns <= 0) return null
        block.single?.let { return flag(it, l10n) }
        return l10n.t(Settings.modelRoutingRunsOutsideTier, mapOf("count" to block.outsideRuns))
    }

    /** The line under a routed account when some of its runs were outside its tiers; null when none were. */
    fun flag(row: RoutingModelRow, l10n: OrbitL10n = EN): String? {
        if (row.outsideRuns <= 0) return null
        val model = row.model
        if (model != null && model.levels.isEmpty()) {
            return l10n.t(Settings.modelRoutingNoTierRoutedTimes, mapOf("count" to row.outsideRuns))
        }
        val outside = row.tiers.filter { it.outside }.joinToString(" · ") { it.tier }
        return l10n.t(
            Settings.modelRoutingRunsAtOutside,
            mapOf(
                "count" to row.outsideRuns,
                "at" to outside,
                "tiers" to Subagents.tierText(model?.levels.orEmpty(), l10n),
            ),
        )
    }

    /** The folded row of models with no tier and no runs. */
    fun idleFold(count: Int, open: Boolean, l10n: OrbitL10n = EN) =
        "${if (open) "▾" else "▸"} ${l10n.t(Settings.modelRoutingNoTierNoRuns, mapOf("count" to count))}"

    /** The line over the list: the period's runs, share done, cost, how many moved on and went without a size, and how many models
     *  ran outside their tiers (the second, flagged, part); null second part when none did. */
    fun totals(groups: List<SubagentReportGroup>, sections: RoutingSections, period: ReportPeriod, l10n: OrbitL10n = EN): Pair<String, String?> {
        if (groups.isEmpty()) return noneRan(period, l10n) to null
        val runs = groups.sumOf { it.runs }
        val calls = groups.sumOf { it.workflowCalls }
        val done = percent(groups.sumOf { it.done }, groups.sumOf { it.ended })
        val noSize = percent(groups.sumOf { it.noSize }, groups.filter { routed(it.tier) }.sumOf { it.runs })
        val line = buildString {
            append(l10n.t(Settings.modelRoutingRunsCount, mapOf("count" to runs)))
            if (calls > 0) append(", ${l10n.t(Settings.modelRoutingWorkflowCallsOfThem, mapOf("count" to calls))}")
            done?.let { append(" · ${l10n.t(Settings.modelRoutingDonePercent, mapOf("percent" to it))}") }
            append(" · ${costText(groups.sumOf { it.costUsd })}")
            append(" · ${l10n.t(Settings.modelRoutingMovedOnCount, mapOf("count" to groups.sumOf { it.movedOn }))}")
            noSize?.let { append(" · ${l10n.t(Settings.modelRoutingWithoutSizePercent, mapOf("percent" to it))}") }
        }
        val outside = sections.tiered.count { it.outsideRuns > 0 }
        return line to if (outside == 0) null
            else l10n.t(Settings.modelRoutingModelsOutsideTier, mapOf("count" to outside))
    }

    private fun routed(tier: String) = tier != "named" && tier != "not-routed"

    /** The report's subagents; a body that is not the report (an older server's 404 page, a list) reads as none. */
    fun decode(body: JsonElement): List<SubagentReportGroup> = ((body as? JsonObject)?.list("subagents")).orEmpty().mapNotNull { row ->
        val tier = row.str("tier")?.takeIf { it.isNotEmpty() } ?: return@mapNotNull null
        SubagentReportGroup(tier, row.str("provider"), row.str("providerLabel"), row.str("model"), row.str("modelLabel"),
            row.int("runs") ?: 0, row.int("workflowCalls") ?: 0, row.int("ended") ?: 0, row.int("done") ?: 0,
            row.dbl("costUsd") ?: 0.0, row.int("movedOn") ?: 0, row.int("noSize") ?: 0)
    }

    private fun rowKey(provider: String?, model: String?) = "${provider.orEmpty()}\n${model.orEmpty()}"

    private fun sum(groups: List<SubagentReportGroup>) = RunFigures(groups.sumOf { it.runs }, groups.sumOf { it.ended },
        groups.sumOf { it.done }, groups.sumOf { it.costUsd }, groups.sumOf { it.movedOn })

    private fun sumFigures(parts: List<RunFigures>) = RunFigures(parts.sumOf { it.runs }, parts.sumOf { it.ended }, parts.sumOf { it.done },
        parts.sumOf { it.costUsd }, parts.sumOf { it.movedOn })

    private data class Listed(val provider: SubagentProvider, val model: SubagentTierModel, val order: Int)

    /**
     * A model id with an engine's wrapping taken off, as the server's modelRuleKey (apiserver model-identity.ts) and the web's spell it:
     * lower case, a `["vendor", "model"]` token read as its model, a `[variant]` dropped, a `vendor/` prefix dropped, a dot between
     * digits written as a dash. For a report row the tier list does not have, so has no identity: `gpt-6.2-sol` there is still GPT-6.2
     * Sol's `gpt-6-2-sol`.
     */
    fun modelRuleKey(model: String): String {
        var id = model.trim()
        if (id.startsWith("[")) {
            val last = runCatching { (Json.parseToJsonElement(id) as? JsonArray)?.lastOrNull() as? JsonPrimitive }.getOrNull()
            if (last != null && last.isString) id = last.content
        }
        id = id.lowercase().replace(Regex("""\[.*]$"""), "")
        id = id.substring(id.lastIndexOf('/') + 1)
        return id.replace(Regex("""(\d)\.(?=\d)"""), "$1-").ifEmpty { model }
    }

    /**
     * The tier list and the report, joined on provider slug and model id (web routingSections): a report row names the provider and
     * model routing picked, which are the tier list's slug and model. Each section's accounts are then gathered into one block per
     * model, by the tier list's identity.
     */
    fun sections(providers: List<SubagentProvider>, groups: List<SubagentReportGroup>): RoutingSections {
        val listed = LinkedHashMap<String, Listed>()
        for (provider in providers) for (model in provider.models) {
            val key = rowKey(provider.slug, model.model)
            if (key !in listed) listed[key] = Listed(provider, model, listed.size)
        }
        // Which model a row is: the tier list's identity, so one model's accounts on every provider are one block. A row the tier list
        // does not have falls back to its id's rule key, so it still joins its model.
        fun identityOf(key: String) = listed[key]?.model?.identity?.key ?: modelRuleKey(key.substringAfter('\n'))
        val routed = LinkedHashMap<String, MutableList<SubagentReportGroup>>()
        val named = LinkedHashMap<String, MutableList<SubagentReportGroup>>()
        val notRouted = LinkedHashMap<String, MutableList<SubagentReportGroup>>()
        for (group in groups) {
            val into = when (group.tier) { "named" -> named; "not-routed" -> notRouted; else -> routed }
            into.getOrPut(rowKey(group.provider, group.model)) { mutableListOf() } += group
        }

        fun row(key: String, picked: List<SubagentReportGroup>): RoutingModelRow {
            val entry = listed[key]
            val first = picked.firstOrNull()
            val levels = entry?.model?.levels
            val tiers = Subagents.LEVELS.mapNotNull { tier ->
                val at = picked.filter { it.tier == tier }
                // A model the list no longer has cannot be said to be outside its tier.
                if (at.isEmpty()) null else TierRuns(tier, sum(at), levels != null && tier !in levels)
            }
            return RoutingModelRow(key, entry?.provider, entry?.model,
                modelLabel = entry?.model?.identity?.name ?: first?.modelLabel ?: entry?.model?.model ?: EN.t(Settings.modelRoutingNoModel),
                providerLabel = entry?.provider?.label ?: first?.providerLabel,
                figures = sum(picked), tiers = tiers, outsideRuns = tiers.filter { it.outside }.sumOf { it.runs })
        }
        fun order(key: String) = listed[key]?.order ?: Int.MAX_VALUE
        val byRuns = compareByDescending<RoutingModelRow> { it.runs }.thenBy { order(it.key) }
        // A section's accounts as one block per model: the first account (most runs) names it, the accounts' runs are summed; the
        // models by name, the numbers in them as numbers.
        fun blocks(rows: List<RoutingModelRow>): List<RoutingModelBlock> =
            rows.sortedWith(byRuns).groupBy { identityOf(it.key) }.values.map { accounts ->
                val tiers = Subagents.LEVELS.mapNotNull { tier ->
                    val at = accounts.flatMap { account -> account.tiers.filter { it.tier == tier } }
                    if (at.isEmpty()) null else TierRuns(tier, sumFigures(at.map { it.figures }), at.any { it.outside })
                }
                RoutingModelBlock(accounts.first().key,
                    // The vendor's name where an account has one, so an unlisted account's id does not name the model.
                    accounts.firstNotNullOfOrNull { it.model?.identity?.name } ?: accounts.first().modelLabel,
                    accounts, sumFigures(accounts.map { it.figures }), tiers, accounts.sumOf { it.outsideRuns })
            }.sortedWith { a, b -> Subagents.compareNatural(a.modelLabel, b.modelLabel) }

        val tiered = mutableListOf<RoutingModelRow>()
        val idle = mutableListOf<RoutingModelRow>()
        for ((key, entry) in listed) {
            if (key in routed) continue
            val ranAtAll = key in named || key in notRouted
            if (entry.model.levels.isNotEmpty()) tiered += row(key, emptyList())
            else if (!ranAtAll) idle += row(key, emptyList())
        }
        for ((key, picked) in routed) tiered += row(key, picked)
        // An idle account of a model that has a tiered block is one of that model's accounts, not a model of its own.
        val tieredModels = tiered.map { identityOf(it.key) }.toSet()
        fun rest(map: Map<String, List<SubagentReportGroup>>) = blocks(map.map { (key, picked) -> row(key, picked) })
        return RoutingSections(blocks(tiered + idle.filter { identityOf(it.key) in tieredModels }), rest(named), rest(notRouted),
            blocks(idle.filter { identityOf(it.key) !in tieredModels }))
    }
}
