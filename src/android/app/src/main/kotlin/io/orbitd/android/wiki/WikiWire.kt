package io.orbitd.android.wiki

import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.navigation.ObjectId
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.*

// The Wiki's wire types, transcribed from OrbitKit `Models/Wiki*.swift` (the fixed iOS baseline).
// Closed sets stay the raw words the server sent, so a value one release ahead reads as unknown
// instead of failing the page; every field a page draws is optional for the same reason.

/** Either spelling of an id: a UUID or its public form name the same object. */
internal fun wikiKey(id: String?): String = id?.let { ObjectId.canonical(it) ?: it }.orEmpty()
internal fun sameWikiId(a: String?, b: String?) = a != null && b != null && wikiKey(a) == wikiKey(b)

/** OrbitKit `PublicID.toPublic`: a UUID's 16 bytes as Base62, the spelling the deployment's own routes use. */
internal fun wikiPublicId(id: String): String = ObjectId.toPublic(id)

internal fun <T> JsonElement?.lenient(serializer: KSerializer<T>): T? =
    this?.takeIf { it !is JsonNull }?.let { runCatching { Wire.json.decodeFromJsonElement(serializer, it) }.getOrNull() }
internal fun JsonElement?.text(): String? = (this as? JsonPrimitive)?.takeIf { it.isString }?.content
internal fun JsonElement?.integer(): Int? = (this as? JsonPrimitive)?.takeIf { !it.isString }?.let { it.intOrNull ?: it.doubleOrNull?.takeIf { d -> d == Math.floor(d) }?.toInt() }
internal fun JsonElement?.bool(): Boolean? = (this as? JsonPrimitive)?.takeIf { !it.isString }?.booleanOrNull
internal operator fun JsonElement?.get(key: String): JsonElement? = (this as? JsonObject)?.get(key)

// MARK: an anchor

@Serializable
data class WikiAnchorCheck(val state: String? = null, val ref: String? = null, val at: String? = null)

@Serializable
data class WikiAnchor(
    val type: String? = null, val path: String? = null, val symbol: String? = null, val regionSha256: String? = null,
    val sha: String? = null, val criterionId: String? = null, val semanticHash: String? = null, val contentHash: String? = null,
    val command: String? = null, val expectedExit: Int? = null, val ref: String? = null, val check: WikiAnchorCheck? = null,
    /** A code anchor learned when no code could be read, held to no tree yet (contract `anchorRules.deferred`). */
    val deferred: Boolean? = null,
)

// MARK: a space

/** Contract `space.settings.maintenance`; a key left out reads as its default, a null look-back is all history. Its
 * `provider` and `listId` are history the server keeps from before server execution, which this client does not read. */
data class WikiMaintenanceSettings(val enabled: Boolean, val workspaceId: String?, val dailyRunLimit: Int, val lookbackDays: Int?) {
    companion object {
        val default = WikiMaintenanceSettings(false, null, 8, 14)
        val dailyRunLimitRange = 1..48
        val lookbackDaysRange = 0..365
        fun read(element: JsonElement?): WikiMaintenanceSettings? {
            val c = element as? JsonObject ?: return null
            val limit = c["dailyRunLimit"].integer()?.takeIf { it in dailyRunLimitRange }
            val lookback = if (c.containsKey("lookbackDays") && c["lookbackDays"] is JsonNull) null
                else c["lookbackDays"].integer()?.takeIf { it in lookbackDaysRange } ?: default.lookbackDays
            return WikiMaintenanceSettings(c["enabled"].bool() ?: default.enabled, c["workspaceId"].text(), limit ?: default.dailyRunLimit, lookback)
        }
    }
}

@Serializable
data class WikiSpaceSettings(
    val push: Boolean? = null, val autoAcceptReinforce: Boolean? = null,
    @kotlinx.serialization.SerialName("maintenance") val maintenanceJson: JsonElement? = null,
    val reviewMode: String? = null,
    val reviewModeChangedAt: String? = null, val reviewModeChangedBy: String? = null,
) {
    val maintenance: WikiMaintenanceSettings? get() = WikiMaintenanceSettings.read(maintenanceJson)
}

@Serializable
data class WikiUsageEntry(val entryId: String, val title: String? = null, val total: Int? = null, val pushed: Int? = null,
    val searched: Int? = null, val fetched: Int? = null)

@Serializable
data class WikiUsage(val days: Int? = null, val sessionsPushed: Int? = null, val searches: Int? = null, val gets: Int? = null,
    val entries: List<WikiUsageEntry>? = null)

/** One row of Wiki settings' Workspaces section, or of what Add workspace offers (contract `space.workspaces`). */
@Serializable
data class WikiSpaceWorkspaceRow(val id: String, val name: String, val runner: String? = null, val inWiki: Boolean = false)

/** `GET /wiki/spaces/:id/workspaces`: who is in the wiki, and who can be added to it. */
@Serializable
data class WikiSpaceWorkspaces(val workspaces: List<WikiSpaceWorkspaceRow> = emptyList(), val addable: List<WikiSpaceWorkspaceRow> = emptyList())

/** One wiki in Trash (contract `space.trash.list`): the name and repository it had, which a restore gives back, when it
 * was moved and when it is deleted for good, and its active entries. */
@Serializable
data class WikiTrashRow(val id: String, val slug: String = "", val title: String? = null, val repoUrlNorm: String? = null,
    val deletedAt: String? = null, val purgeAt: String? = null, val entries: Int = 0) {
    /** What its row calls it, and so does what a restore says. */
    val name: String get() = title?.takeIf { it.isNotBlank() } ?: slug
}

/** `GET /wiki/trash`: the owner's wikis in Trash, the newest move first. */
@Serializable
data class WikiTrash(val spaces: List<WikiTrashRow> = emptyList())

@Serializable
data class WikiSpace(
    val id: String, val slug: String, val title: String? = null, val repoUrlNorm: String? = null, val rootCommitSha: String? = null,
    val settings: WikiSpaceSettings? = null, val createdAt: String? = null, val updatedAt: String? = null,
    val pendingOps: Int? = null, val usage: WikiUsage? = null,
    /** What of the space's plan waits on the owner (`planWaiting`, c6e66aaef): the drawer's number counts it beside the
     * proposals. Absent from an older server, which then counts the proposals alone. */
    val planWaiting: Int? = null,
    /** The live workspaces bound to the space, in bind order: the space the Wiki opens from one of them. */
    val workspaceIds: List<String>? = null,
    /** The confirmed plan's documents and how many are written; null while the space has no confirmed plan. */
    val docs: WikiDocsDirectory.Counts? = null,
)

// MARK: an entry

@Serializable
data class WikiEntry(
    val id: String, val spaceId: String? = null, val kind: String? = null, val status: String? = null, val trust: String? = null,
    val currentRevision: Int? = null, val title: String? = null, val summary: String? = null, val fields: JsonElement? = null,
    val topics: List<String>? = null, val aliases: List<String>? = null, val anchors: List<WikiAnchor>? = null,
    val anchorState: String? = null, val anchorCheckedRef: String? = null, val anchorCheckedAt: String? = null,
    val tainted: Boolean? = null, val challenged: Boolean? = null, val unsupported: Boolean? = null, val pinned: Boolean? = null,
    val supersedesId: String? = null, val supersededById: String? = null, val validFrom: String? = null, val validTo: String? = null,
    val recordedAt: String? = null, val retiredAt: String? = null,
) {
    /** The title, or the id when the server sent none: a blank row reads as broken. */
    val displayTitle: String get() = title?.takeIf { it.isNotBlank() } ?: id
    /** Whether agents are still handed it. A retired, superseded or rejected entry still reads. */
    val isEnded: Boolean get() = status == "retired" || status == "superseded" || status == "rejected"
}

@Serializable
data class WikiSource(val id: String, val kind: String? = null, val ref: String? = null, val locator: JsonElement? = null,
    val quote: String? = null, val quoteVerified: Boolean? = null, val state: String? = null, val tainted: Boolean? = null,
    val createdAt: String? = null)

@Serializable
data class WikiRevision(val id: String, val revision: Int? = null, val title: String? = null, val summary: String? = null,
    val authorKind: String? = null, val authorSessionId: String? = null, val changesetOpId: String? = null, val createdAt: String? = null,
    val authorUserId: String? = null)

@Serializable
data class WikiExposure(val sessionId: String? = null, val entryId: String? = null, val revision: Int? = null,
    val channel: String? = null, val at: String? = null)

@Serializable
data class WikiOpVerification(val verdict: String? = null, val reason: String? = null, val model: String? = null,
    val at: String? = null, val duplicateOf: String? = null, val evidence: String? = null)

/** `GET /wiki/entries/:id?include=sources,history,exposure`: the entry's fields at the top level, and its lists. */
data class WikiEntryDetail(val entry: WikiEntry, val sources: List<WikiSource> = emptyList(),
    val history: List<WikiRevision> = emptyList(), val exposure: List<WikiExposure> = emptyList(),
    val changesetId: String? = null, val appliedByMode: String? = null, val verification: WikiOpVerification? = null) {
    @Serializable
    private class Extras(val sources: List<WikiSource>? = null, val history: List<WikiRevision>? = null,
        val exposure: List<WikiExposure>? = null, val changesetId: String? = null, val appliedByMode: String? = null,
        val verification: WikiOpVerification? = null)
    companion object {
        fun decode(element: JsonElement): WikiEntryDetail {
            val entry = Wire.json.decodeFromJsonElement(WikiEntry.serializer(), element)
            val extras = Wire.json.decodeFromJsonElement(Extras.serializer(), element)
            return WikiEntryDetail(entry, extras.sources.orEmpty(), extras.history.orEmpty(), extras.exposure.orEmpty(),
                extras.changesetId, extras.appliedByMode, extras.verification)
        }
    }
}

// MARK: changesets, and Review

@Serializable
data class WikiSimilar(val id: String, val kind: String? = null, val title: String? = null, val status: String? = null,
    val trust: String? = null, val score: Double? = null, val rejectedReason: String? = null, val rejectedBecause: String? = null)

@Serializable
data class WikiChangesetOp(
    val id: String, val changesetId: String? = null, val seq: Int? = null, val op: String? = null, val entryId: String? = null,
    val baseRevision: Int? = null, val payload: JsonElement? = null, val similar: List<WikiSimilar>? = null,
    val tainted: Boolean? = null, val decision: String? = null, val decisionReason: String? = null, val decisionNote: String? = null,
    val resultEntryId: String? = null, val resultRevision: Int? = null, val decidedAt: String? = null,
    val verification: WikiOpVerification? = null, val appliedByMode: String? = null, val spotCheck: Boolean? = null,
    /** The current title of the entry `entryId` names — Review's read adds it, so a card can name an entry no other read
     * holds. Null when the op names none, and on every other read. */
    val entryTitle: String? = null,
)

@Serializable
data class WikiChangeset(
    val id: String, val spaceId: String? = null, val origin: String? = null, val sessionId: String? = null,
    val toolCallId: String? = null, val rationale: String? = null, val status: String? = null, val createdAt: String? = null,
    val decidedAt: String? = null, val expiresAt: String? = null, val ops: List<WikiChangesetOp>? = null,
)

@Serializable
data class WikiChangesetCounts(val applied: Int = 0, val auto: Int = 0, val unreviewed: Int = 0,
    val rejectedByCheck: Int = 0, val toReview: Int = 0)

@Serializable
data class WikiRevertPlan(val adds: Int, val amends: Int, val retires: Int? = null, val supersedes: Int? = null)

/** `GET /wiki/changesets/:id`: the changeset's own fields at the top level, and what the read adds. */
data class WikiChangesetView(val changeset: WikiChangeset, val appliedByMode: String? = null,
    val entries: List<WikiEntry> = emptyList(), val counts: WikiChangesetCounts = WikiChangesetCounts(),
    val revertible: Boolean = false, val revert: WikiRevertPlan? = null) {
    val id: String get() = changeset.id
    @Serializable
    private class Extras(val appliedByMode: String? = null, val entries: List<WikiEntry>? = null,
        val counts: WikiChangesetCounts? = null, val revertible: Boolean? = null, val revert: WikiRevertPlan? = null)
    companion object {
        fun decode(element: JsonElement): WikiChangesetView {
            val changeset = Wire.json.decodeFromJsonElement(WikiChangeset.serializer(), element)
            val extras = Wire.json.decodeFromJsonElement(Extras.serializer(), element)
            return WikiChangesetView(changeset, extras.appliedByMode, extras.entries.orEmpty(),
                extras.counts ?: WikiChangesetCounts(), extras.revertible ?: false, extras.revert)
        }
    }
}

@Serializable
data class WikiTimelineItem(
    val opId: String, val op: String? = null, val decision: String? = null, val origin: String? = null, val at: String? = null,
    val entryId: String? = null, val title: String? = null, val kind: String? = null, val status: String? = null,
    val trust: String? = null, val supersededById: String? = null, val supersededByTitle: String? = null, val reason: String? = null,
    val appliedByMode: String? = null, val spotCheck: Boolean? = null, val changesetId: String? = null,
    val changesetAppliedByMode: String? = null,
    /** The person who wrote the revision the op made; null for an op accepted as it was proposed, which keeps nobody. */
    val authorUserId: String? = null,
)

@Serializable
data class WikiTimeline(val items: List<WikiTimelineItem>? = null)

/** One entry a search found. The last four say how old it is (contract `agentSurface.toolSpecs.wiki_search.age`), as
 * the server spells each time; null from a server that predates them, and for a check not made yet. */
@Serializable
data class WikiSearchHit(val id: String, val kind: String? = null, val title: String? = null, val summary: String? = null,
    val trust: String? = null, val anchorState: String? = null, val match: List<String>? = null, val topics: List<String>? = null,
    val recordedAt: String? = null, val changedAt: String? = null, val anchorCheckedRef: String? = null,
    val anchorCheckedAt: String? = null)

/** `unavailable` says why nothing could be looked up (contract `searchUnavailable`, [WikiSearchUnavailable]); null on an
 * answer that searched a wiki. Kept as the server spelled it, so a value newer than this build still decodes. */
@Serializable
data class WikiSearchResponse(val q: String? = null, val hits: List<WikiSearchHit>? = null, val unavailable: String? = null,
    val docs: WikiDocSearch? = null)

/** What `include=docs` adds to a search (contract `docs.reads.search`): the sections that matched. [searched] is false when
 * the documents were not looked at, [total] counts them all, [words] are the ones to mark. Null from an older server. */
@Serializable
data class WikiDocSearch(val searched: Boolean? = null, val total: Int? = null, val words: List<String>? = null,
    val hits: List<WikiDocSearchHit>? = null)

/** A written section of a document; [snippet] is the sentence that matched, null when only titles did. */
@Serializable
data class WikiDocSearchHit(val spaceSlug: String, val docSlug: String, val docTitle: String, val sectionKey: String,
    val sectionTitle: String, val snippet: String? = null)

/** The closed set behind [WikiSearchResponse.unavailable] (src/shared `WIKI_SEARCH_UNAVAILABLE`). */
object WikiSearchUnavailable {
    const val NO_WIKI = "no_wiki"
    const val WIKI_IN_TRASH = "wiki_in_trash"
    val all = listOf(NO_WIKI, WIKI_IN_TRASH)
}

@Serializable
data class WikiChangeResult(val changesetId: String? = null, val replayed: Boolean? = null, val ops: List<Outcome>? = null) {
    @Serializable
    data class Outcome(val seq: Int? = null, val status: String? = null, val entryId: String? = null, val revision: Int? = null,
        val reasons: List<Reason>? = null)
    @Serializable
    data class Reason(val code: String? = null, val message: String? = null)
}

// MARK: health (contract `maintenance.health`)

data class WikiMaintenanceHealth(
    val look: String, val enabled: Boolean, val lastOkAt: String? = null, val lastRunAt: String? = null,
    val consecutiveFailures: Int = 0, val backlog: Int = 0, val oldestPendingAt: String? = null, val lagSeconds: Int = 0,
    val dailyLimitReached: Boolean = false, val held: Held? = null, val running: Running? = null,
    val lastRun: LastRun? = null, val lastFailure: LastFailure? = null,
) {
    data class Held(val reason: String, val at: String)
    /** The run under way: its session, and — from P9 — the server's job when the server runs it. */
    data class Running(val sessionId: String?, val jobId: String?, val startedAt: String)
    /** The run that ended last: its session, or the server's job, whose page View run opens instead. */
    data class LastRun(val sessionId: String?, val jobId: String?, val outcome: String?, val endedAt: String)
    data class LastFailure(val kind: String, val reason: String?, val at: String, val sessionId: String?, val jobId: String?)
    companion object {
        /** Every field reads as its default when a server one release apart leaves it out. */
        fun read(element: JsonElement?): WikiMaintenanceHealth {
            val c = element as? JsonObject ?: JsonObject(emptyMap())
            val held = (c["held"] as? JsonObject)?.let { h ->
                val reason = h["reason"].text()?.takeIf { it in setOf("daily_limit_reached", "review_queue_full") }
                val at = h["at"].text()
                if (reason != null && at != null) Held(reason, at) else null
            }
            val running = (c["running"] as? JsonObject)?.let { r -> r["startedAt"].text()?.let { Running(r["sessionId"].text(), r["jobId"].text(), it) } }
            val lastRun = (c["lastRun"] as? JsonObject)?.let { r -> r["endedAt"].text()?.let { LastRun(r["sessionId"].text(), r["jobId"].text(), r["outcome"].text(), it) } }
            val lastFailure = (c["lastFailure"] as? JsonObject)?.let { f ->
                val kind = f["kind"].text(); val at = f["at"].text()
                if (kind != null && at != null) LastFailure(kind, f["reason"].text(), at, f["sessionId"].text(), f["jobId"].text()) else null
            }
            val look = c["look"].text()?.takeIf { it in setOf("off", "failing", "running", "behind", "ok") } ?: "unknown"
            return WikiMaintenanceHealth(look, c["enabled"].bool() ?: false, c["lastOkAt"].text(), c["lastRunAt"].text(),
                c["consecutiveFailures"].integer() ?: 0, c["backlog"].integer() ?: 0, c["oldestPendingAt"].text(),
                c["lagSeconds"].integer() ?: 0, c["dailyLimitReached"].bool() ?: false, held, running, lastRun, lastFailure)
        }
    }
}

/** What the space's repository steps depend on (contract `repoOps.looks`, P2), and what the latest maintenance run read
 * of it (docs/wiki-repo-tiers-design.md §7.1): its [tier] — `git`, `folder`, `sessions` or `wrong_repository`, null
 * while no run has read it or from an older control plane — why it read less than git, that reason as one sentence, and
 * when it was read. */
data class WikiSpaceRepoHealth(val look: String, val pending: Int = 0, val tier: String? = null, val reason: String? = null,
    val detail: String? = null, val checkedAt: String? = null) {
    companion object {
        fun read(element: JsonElement?): WikiSpaceRepoHealth? {
            val c = element as? JsonObject ?: return null
            return WikiSpaceRepoHealth(c["look"].text() ?: "unknown", c["pending"].integer() ?: 0, c["tier"].text(),
                c["reason"].text(), c["detail"].text(), c["checkedAt"].text())
        }
    }
}

/** What a maintenance run read of the repository (contract `jobs.read.job.repo`, design §7.4); null for any other kind
 * and before its probe. */
data class WikiJobRepo(val tier: String, val reason: String? = null, val detail: String? = null) {
    companion object {
        fun read(element: JsonElement?): WikiJobRepo? {
            val c = element as? JsonObject ?: return null
            return WikiJobRepo(c["tier"].text() ?: return null, c["reason"].text(), c["detail"].text())
        }
    }
}

/** Whether the server runs this account's wiki (contract `jobs.executor.read`): a control plane older than P9 sends
 * none, and the server-only parts are then not drawn. */
data class WikiExecutorView(val mode: String, val serverExecutes: Boolean) {
    companion object {
        fun read(element: JsonElement?): WikiExecutorView? {
            val c = element as? JsonObject ?: return null
            return WikiExecutorView(c["mode"].text() ?: "unknown", c["serverExecutes"].bool() ?: false)
        }
    }
}

/** The deployment's System model (contract `systemModel.read`): its name and state, never its address or key. The
 * health read carries the same without `executor`, beside a space's health. */
data class WikiSystemModelStatus(
    val state: String, val model: String? = null, val since: String? = null, val checkedAt: String? = null,
    val workerSeenAt: String? = null, val executor: WikiExecutorView? = null,
) {
    companion object {
        fun read(element: JsonElement?): WikiSystemModelStatus {
            val c = element as? JsonObject ?: JsonObject(emptyMap())
            return WikiSystemModelStatus(c["state"].text() ?: "unknown", c["model"].text(), c["since"].text(),
                c["checkedAt"].text(), c["workerSeenAt"].text(), WikiExecutorView.read(c["executor"]))
        }
    }
}

data class WikiSpaceHealth(
    val spaceId: String, val entries: Int, val maintenance: WikiMaintenanceHealth,
    val repo: WikiSpaceRepoHealth? = null, val executor: WikiExecutorView? = null, val systemModel: WikiSystemModelStatus? = null,
) {
    /** The server runs this account's wiki: what the status line's reasons and Activity's Runs band ask first. */
    val serverExecutes: Boolean get() = executor?.serverExecutes == true
    companion object {
        fun decode(element: JsonElement): WikiSpaceHealth {
            val c = element.jsonObject
            return WikiSpaceHealth(requireNotNull(c["spaceId"].text()), requireNotNull(c["entries"].integer()),
                WikiMaintenanceHealth.read(c["maintenance"]), WikiSpaceRepoHealth.read(c["repo"]),
                WikiExecutorView.read(c["executor"]), c["systemModel"]?.takeIf { it !is JsonNull }?.let(WikiSystemModelStatus::read))
        }
    }
}

// MARK: the server's runs (contract `jobs.read`, P9)

/** One model call of a run, as its call log shows it: its metadata alone, never its prompt or answer. */
data class WikiJobCall(
    val id: String, val step: String, val unit: String, val attempt: Int = 1, val attempts: Int = 0, val state: String,
    val enqueuedAt: String, val startedAt: String? = null, val endedAt: String? = null, val inputTokens: Int? = null,
    val outputTokens: Int? = null, val httpStatus: Int? = null, val error: String? = null, val errorKind: String? = null,
    val ahead: Int? = null,
) {
    companion object {
        fun read(element: JsonElement?): WikiJobCall? {
            val c = element as? JsonObject ?: return null
            return WikiJobCall(c["id"].text() ?: "", c["step"].text() ?: "", c["unit"].text() ?: "", c["attempt"].integer() ?: 1,
                c["attempts"].integer() ?: 0, c["state"].text() ?: "unknown", c["enqueuedAt"].text() ?: "", c["startedAt"].text(),
                c["endedAt"].text(), c["inputTokens"].integer(), c["outputTokens"].integer(), c["httpStatus"].integer(),
                c["error"].text(), c["errorKind"].text(), c["ahead"].integer())
        }
    }
}

/** A run's calls counted by state, and the tokens they reported. */
data class WikiJobCallCounts(
    val total: Int = 0, val queued: Int = 0, val running: Int = 0, val succeeded: Int = 0, val failed: Int = 0,
    val cancelled: Int = 0, val inputTokens: Int = 0, val outputTokens: Int = 0,
) {
    companion object {
        fun read(element: JsonElement?): WikiJobCallCounts {
            val c = element as? JsonObject ?: return WikiJobCallCounts()
            return WikiJobCallCounts(c["total"].integer() ?: 0, c["queued"].integer() ?: 0, c["running"].integer() ?: 0,
                c["succeeded"].integer() ?: 0, c["failed"].integer() ?: 0, c["cancelled"].integer() ?: 0,
                c["inputTokens"].integer() ?: 0, c["outputTokens"].integer() ?: 0)
        }
    }
}

/** A run's position as its pipeline writes it: one step, and, when it counts, done of total. */
data class WikiJobProgress(val step: String? = null, val done: Int? = null, val total: Int? = null) {
    companion object {
        fun read(element: JsonElement?): WikiJobProgress? {
            val c = element as? JsonObject ?: return null
            return WikiJobProgress(c["step"].text(), c["done"].integer(), c["total"].integer())
        }
    }
}

/** One server run of the space — one `wiki_job` row, as Activity reads it (contract `jobs.read.job`). */
data class WikiJob(
    val id: String, val kind: String, val state: String, val waitingFor: String? = null, val priority: Int = 0,
    val attempts: Int = 0, val createdAt: String, val updatedAt: String, val startedAt: String? = null, val endedAt: String? = null,
    val nextAttemptAt: String? = null, val failureKind: String? = null, val error: String? = null, val ahead: Int? = null,
    val progress: WikiJobProgress? = null, val calls: WikiJobCallCounts = WikiJobCallCounts(),
    val nextCall: NextCall? = null, val requests: List<WikiJobCall> = emptyList(), val repo: WikiJobRepo? = null,
) {
    /** Of its calls that wait, the one the queue reaches first. */
    data class NextCall(val ahead: Int, val enqueuedAt: String)
    companion object {
        fun read(element: JsonElement?): WikiJob? {
            val c = element as? JsonObject ?: return null
            return WikiJob(c["id"].text() ?: "", c["kind"].text() ?: "unknown", c["state"].text() ?: "unknown",
                c["waitingFor"].text(), c["priority"].integer() ?: 0, c["attempts"].integer() ?: 0,
                c["createdAt"].text() ?: "", c["updatedAt"].text() ?: c["createdAt"].text() ?: "", c["startedAt"].text(),
                c["endedAt"].text(), c["nextAttemptAt"].text(), c["failureKind"].text(), c["error"].text(), c["ahead"].integer(),
                WikiJobProgress.read(c["progress"]), WikiJobCallCounts.read(c["calls"]),
                (c["nextCall"] as? JsonObject)?.let { n -> n["enqueuedAt"].text()?.let { NextCall(n["ahead"].integer() ?: 0, it) } },
                (c["requests"] as? JsonArray)?.mapNotNull(WikiJobCall::read).orEmpty(), WikiJobRepo.read(c["repo"]))
        }
    }
}

/** `GET /wiki/spaces/:id/jobs`: the space's newest server runs, newest first (contract `jobs.read`). */
data class WikiJobsRead(val spaceId: String, val jobs: List<WikiJob>) {
    companion object {
        fun decode(element: JsonElement): WikiJobsRead {
            val c = element as? JsonObject ?: JsonObject(emptyMap())
            return WikiJobsRead(c["spaceId"].text() ?: "", (c["jobs"] as? JsonArray)?.mapNotNull(WikiJob::read).orEmpty())
        }
    }
}

// MARK: articles (contract `articles`)

@Serializable
data class WikiArticlePartRef(val part: Int, val kind: String? = null, val title: String? = null, val entryCount: Int? = null,
    val generatedAt: String? = null)

@Serializable
data class WikiArticleDirectory(val spaceId: String? = null, val categories: List<Category>? = null, val uncategorized: List<Topic>? = null) {
    @Serializable
    data class Topic(val slug: String, val title: String? = null, val description: String? = null, val category: String? = null,
        val article: WikiArticlePartRef? = null, val parts: List<WikiArticlePartRef>? = null)
    @Serializable
    data class Category(val key: String, val title: String? = null, val topics: List<Topic>? = null)
}

@Serializable
data class WikiArticleSentence(val text: String, val notes: List<Int>)

@Serializable
data class WikiArticleBlock(val heading: String? = null, val sentences: List<WikiArticleSentence>)

@Serializable
data class WikiArticleFootnote(val n: Int, val entryId: String, val revision: Int? = null, val entry: Entry? = null) {
    @Serializable
    data class Entry(val id: String, val kind: String? = null, val title: String? = null, val summary: String? = null,
        val status: String? = null, val trust: String? = null, val currentRevision: Int? = null)
}

@Serializable
data class WikiArticle(
    val spaceId: String? = null, val topic: Topic, val part: Int, val kind: String? = null, val title: String? = null,
    val blocks: List<WikiArticleBlock>, val footnotes: List<WikiArticleFootnote>, val entryCount: Int? = null,
    val entryIds: List<String>? = null, val entries: List<WikiEntry>? = null, val chars: Int? = null,
    val generatedAt: String? = null, val ref: String? = null, val model: String? = null,
    val overview: WikiArticlePartRef? = null, val parts: List<WikiArticlePartRef>? = null,
) {
    @Serializable
    data class Topic(val slug: String, val title: String? = null, val category: String? = null, val categoryTitle: String? = null)
}

@Serializable
data class WikiArticleIndex(val spaceId: String? = null, val items: List<Item>) {
    @Serializable
    data class Item(val part: Int, val kind: String? = null, val title: String? = null, val entryCount: Int? = null,
        val initial: String? = null, val topic: Topic)
    @Serializable
    data class Topic(val slug: String, val title: String? = null)
}

@Serializable
data class WikiTopicView(val slug: String, val title: String? = null, val description: String? = null,
    val declared: Boolean? = null, val entryCount: Int? = null, val entries: List<WikiEntry>? = null)

// MARK: documents (contract `docs`)

@Serializable
data class WikiDocsPlanRef(val version: Int, val confirmedAt: String? = null)

@Serializable
data class WikiDocsDirectory(val spaceId: String? = null, val plan: WikiDocsPlanRef? = null, val docs: Counts? = null,
    val categories: List<Category>) {
    @Serializable
    data class Section(val key: String, val number: Int? = null, val title: String, val kind: String? = null,
        val written: Boolean? = null, val stale: Boolean? = null)
    @Serializable
    data class Doc(val slug: String, val number: String? = null, val title: String, val question: String? = null,
        val written: Boolean? = null, val status: String? = null, val updatedAt: String? = null, val planVersion: Int? = null,
        val sections: List<Section>? = null,
        /** The first two sentences of its first section, cut at 200 characters (contract `docs.lead`); null until it is
         * written, and from a server before the lead. */
        val lead: String? = null)
    @Serializable
    data class Category(val key: String, val number: Int? = null, val title: String, val question: String? = null,
        val forAgents: Boolean? = null, val docs: List<Doc>? = null)
    @Serializable
    data class Counts(val total: Int, val written: Int)
}

@Serializable
data class WikiDocCounts(val sentences: Int, val sourced: Int? = null, val transition: Int? = null, val unsourced: Int? = null,
    val unverified: Int? = null, val withdrawn: Int? = null)

@Serializable
data class WikiDocSentence(val text: String, val status: String, val notes: List<Int>? = null, val newTokens: List<String>? = null,
    val withdrawn: Withdrawn? = null) {
    @Serializable
    data class Withdrawn(val reason: String, val entryId: String? = null, val path: String? = null, val at: String? = null)
}

@Serializable
data class WikiDocBlock(val kind: String, val text: String? = null, val sentences: List<WikiDocSentence>? = null)

@Serializable
data class WikiDocSection(val key: String, val number: Int? = null, val title: String, val kind: String? = null,
    val written: Boolean? = null, val stale: Boolean? = null, val staleAt: String? = null, val generatedAt: String? = null,
    val repoSha: String? = null, val model: String? = null, val blocks: List<WikiDocBlock>? = null)

@Serializable
data class WikiDocFootnote(
    val n: Int, val kind: String, val verdict: String, val checkedBy: String? = null, val quote: String? = null,
    val location: String? = null, val path: String? = null, val sha: String? = null, val lineStart: Int? = null,
    val lineEnd: Int? = null, val section: String? = null, val symbol: String? = null, val excerpt: String? = null,
    val recordId: String? = null, val charStart: Int? = null, val charEnd: Int? = null, val sessionId: String? = null,
    val sessionTitle: String? = null, val seq: Int? = null, val at: String? = null, val label: String? = null,
    val taskId: String? = null, val taskTitle: String? = null, val projectId: String? = null, val projectTitle: String? = null,
    val notePath: String? = null, val viaEntryId: String? = null,
) {
    /** A turn's, an event's or a tool call's footnote opens the transcript at the quoted record (`docs.links.sessionRecord`). */
    val sessionRecord: Pair<String, String>? get() =
        if (kind in setOf("turn", "event", "tool_call") && !sessionId.isNullOrEmpty() && !recordId.isNullOrEmpty()) sessionId to recordId else null
}

@Serializable
data class WikiDocViaEntry(val id: String, val kind: String? = null, val title: String, val status: String? = null,
    val trust: String? = null, val anchorState: String? = null, val notes: List<Int>? = null)

@Serializable
data class WikiPlanRange(val min: Int, val max: Int)

@Serializable
data class WikiDoc(
    val spaceId: String? = null, val slug: String, val number: String? = null, val title: String, val question: String? = null,
    val audience: List<String>? = null, val scopeIn: List<String>? = null, val scopeOut: List<ScopeOut>? = null,
    val category: Category? = null, val length: WikiPlanRange? = null, val planVersion: Int? = null, val written: Boolean,
    val status: String? = null, val writtenFromPlanVersion: Int? = null, val repoSha: String? = null, val updatedAt: String? = null,
    val counts: WikiDocCounts? = null, val unsourcedShare: Double? = null, val sections: List<WikiDocSection>? = null,
    val footnotes: List<WikiDocFootnote>? = null, val entries: List<WikiDocViaEntry>? = null,
) {
    @Serializable
    data class Category(val key: String, val number: Int? = null, val title: String? = null)
    @Serializable
    data class ScopeOut(val text: String, val docs: List<Target>? = null)
    @Serializable
    data class Target(val slug: String, val number: String? = null, val title: String? = null)
}

@Serializable
data class WikiDocsIndex(val spaceId: String? = null, val plan: WikiDocsPlanRef? = null, val items: List<Item>) {
    @Serializable
    data class Item(val kind: String, val title: String, val docSlug: String, val docNumber: String? = null,
        val docTitle: String? = null, val sectionKey: String? = null, val sectionNumber: Int? = null,
        val category: Category? = null, val written: Boolean? = null)
    @Serializable
    data class Category(val key: String, val title: String? = null)
}
