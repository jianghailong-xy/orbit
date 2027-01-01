package io.orbitd.android.management

import android.content.Intent
import androidx.compose.foundation.clickable
import androidx.compose.foundation.layout.*
import androidx.compose.foundation.rememberScrollState
import androidx.compose.foundation.selection.selectable
import androidx.compose.foundation.selection.toggleable
import androidx.compose.foundation.text.selection.SelectionContainer
import androidx.compose.foundation.verticalScroll
import androidx.compose.material3.*
import androidx.compose.runtime.*
import androidx.compose.runtime.saveable.rememberSaveable
import androidx.compose.ui.Alignment
import androidx.compose.ui.Modifier
import androidx.compose.ui.platform.LocalContext
import androidx.compose.ui.res.painterResource
import androidx.compose.ui.semantics.Role
import androidx.compose.ui.semantics.clearAndSetSemantics
import androidx.compose.ui.semantics.contentDescription
import androidx.compose.ui.unit.dp
import io.orbitd.android.OrbitApplication
import io.orbitd.android.R
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.formatDate
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.i18n.LocalOrbitL10n
import io.orbitd.android.navigation.Destination
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.navigation.OrbitRoute
import io.orbitd.android.ui.OrbitDropdownMenu
import io.orbitd.android.ui.OrbitMenuDivider
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.delay
import kotlinx.coroutines.launch
import kotlinx.serialization.json.*
import okhttp3.HttpUrl.Companion.toHttpUrl
import java.time.Instant
import java.time.ZoneId
import java.time.format.DateTimeFormatter
import java.time.temporal.ChronoUnit
import java.util.Date
import java.util.Locale
import java.util.TimeZone

internal fun sharingPath(kind: String, id: String): String = when (kind) {
    "SESSION" -> "sessions"
    "TASK" -> "tasks"
    "PROJECT" -> "projects"
    "WIKI" -> "wiki/spaces"
    "ASK" -> "help/ask"
    else -> throw IllegalArgumentException("Unknown share kind")
} + "/$id/share"

/** The kinds of link Shared links draws, named in its read: a server lists only the kinds a client names (and SESSION, TASK and
 * PROJECT when it names none), so a kind added later never reaches a build that cannot draw it (iOS `APIClient.shareLinks`). */
internal val sharingKinds = listOf("SESSION", "TASK", "PROJECT", "WIKI", "ASK", "PREVIEW")

/** `GET share-links?kind=…`: every link this account has made, of each kind in [sharingKinds] — what Settings' row counts and its
 * page lists. */
internal suspend fun sharingLinks(api: ManagementApi): List<JsonObject> =
    sharingList(api.get("share-links", listOf("kind" to sharingKinds.joinToString(",")))).list("links")

/** A malformed success must not become "Only you" or an empty shared-links list. */
internal fun sharingRead(value: JsonElement, kind: String, id: String): JsonObject {
    val read = value as? JsonObject ?: throw IllegalStateException("Invalid share response")
    require("link" in read) { "Missing share state" }
    require(read["counts"] == null || read["counts"] == JsonNull || read["counts"] is JsonObject) { "Invalid share counts" }
    val link = read["link"]
    if (link != JsonNull) {
        sharingValidateLink(link)
        require(link!!.jsonObject.text("kind") == kind && ObjectId.same(link.jsonObject["root"]!!.jsonObject.text("id"), id)) { "Share response belongs to another resource" }
    }
    return read
}

internal fun sharingList(value: JsonElement): JsonObject {
    val read = value as? JsonObject ?: throw IllegalStateException("Invalid shared-links response")
    val links = read["links"] as? JsonArray ?: throw IllegalStateException("Missing shared-links list")
    // A kind this build does not draw (DRIVE_FILE, say) is skipped, not listed with a Turn off that cannot reach it.
    val known = JsonArray(links.filter { ((it as? JsonObject)?.get("kind") as? JsonPrimitive)?.contentOrNull.let { kind -> kind == null || kind in sharingKinds } })
    known.forEach(::sharingValidateLink)
    return JsonObject(read + ("links" to known))
}

private fun sharingValidateLink(value: JsonElement?) {
    val link = value as? JsonObject ?: throw IllegalStateException("Invalid shared link")
    val root = link["root"] as? JsonObject ?: throw IllegalStateException("Missing share root")
    require(listOf("id", "kind", "state", "token").all { link.text(it).isNotBlank() } && root.text("id").isNotBlank()) { "Incomplete shared link" }
    val include = link["include"] as? JsonObject ?: throw IllegalStateException("Missing included content")
    require(include.values.all { (it as? JsonPrimitive)?.booleanOrNull != null }) { "Invalid included content" }
}

internal fun sharingCanTurnOff(link: JsonObject) = link.text("state") in setOf("ACTIVE", "PAUSED")
internal fun sharingPublicUrl(server: String, token: String): String = server.toHttpUrl().newBuilder()
    .addPathSegment("s").addPathSegment(token).build().toString()
internal fun sharingExpiry(days: Int?, now: Instant = Instant.now()) = buildJsonObject {
    put("expiresAt", days?.let { JsonPrimitive(now.plus(it.toLong(), ChronoUnit.DAYS).toString()) } ?: JsonNull)
}
/** A project's comments and conversations sit under its task pages, idle while those are turned off. */
internal fun sharingLayerEnabled(kind: String, key: String, include: JsonObject): Boolean =
    !(kind == "PROJECT" && key in setOf("commentsAndFiles", "conversations") && include.bool("taskPages") == false)

/** SharePanelCopy / SharedLinksList words, backed by shared `Settings` and `Common` catalog keys. */
internal object ShareCopy {
    private val en = OrbitL10n(UiLanguage.EN)

    val turnOffTitle: String get() = en.t(Settings.sharedLinksTurnOffTitle)
    val turnOffDetail: String get() = en.t(Settings.sharedLinksTurnOffDetail)
    val conversationsRisk: String get() = en.t(Settings.shareConversationsRisk)
    /** What a wiki's Footnotes are, said before that risk. */
    val footnotesDetail: String get() = en.t(Settings.shareFootnotesDetail)
    val live: String get() = en.t(Settings.shareLiveLine)
    val notCurrent: String get() = en.t(Settings.shareNotCurrent)
    val privateDetail: String get() = en.t(Settings.sharePrivateDetail)
    val listSubtitle: String get() = en.t(Settings.sharedLinksSubtitle)

    fun title(kind: String, l10n: OrbitL10n = en) = when (kind) {
        "SESSION" -> l10n.t(Settings.shareTitleSession)
        "TASK" -> l10n.t(Settings.shareTitleTask)
        "PROJECT" -> l10n.t(Settings.shareTitleProject)
        "WIKI" -> l10n.t(Settings.shareTitleWiki)
        "ASK" -> l10n.t(Settings.shareTitleAsk)
        else -> "Share ${kind.lowercase()}"
    }

    fun publicDetail(kind: String, l10n: OrbitL10n = en) =
        if (kind == "SESSION" || kind == "ASK") l10n.t(Settings.sharePublicDetailSession)
        else l10n.t(Settings.sharePublicDetailOther)

    fun countOf(n: Int, noun: String) = "$n $noun${if (n == 1) "" else "s"}"

    fun shortDate(iso: String?, zone: ZoneId = ZoneId.systemDefault(), l10n: OrbitL10n = en): String? =
        isoMs(iso)?.let { ms ->
            if (l10n.language == UiLanguage.EN) {
                DateTimeFormatter.ofPattern("MMM d", Locale.forLanguageTag(l10n.language.tag)).withZone(zone).format(Instant.ofEpochMilli(ms))
            } else {
                l10n.formatDate(Date(ms), TimeZone.getTimeZone(zone))
            }
        }

    /** RelativeTime.span: `5s`, `12m`, `2h 5m`, `3h`, `1d 4h`, `9d`. */
    fun span(seconds: Long): String {
        val s = maxOf(0, seconds)
        if (s < 60) return "${maxOf(1, s)}s"
        if (s < 3_600) return "${s / 60}m"
        if (s < 86_400) { val h = s / 3_600; val m = s % 3_600 / 60; return if (h < 6 && m > 0) "${h}h ${m}m" else "${h}h" }
        val d = s / 86_400; val h = s % 86_400 / 3_600
        return if (d < 3 && h > 0) "${d}d ${h}h" else "${d}d"
    }

    fun ago(iso: String, nowMs: Long): String? = isoMs(iso)?.let { val diff = (nowMs - it) / 1000; if (diff < 10) "just now" else "${span(diff)} ago" }

    fun viewsLine(viewCount: Int, lastViewedAt: String?, nowMs: Long, l10n: OrbitL10n = en): String {
        if (viewCount == 0) return l10n.t(Settings.shareNotOpenedYet)
        lastViewedAt ?: return l10n.t(Settings.shareViewedCount, mapOf("count" to viewCount))
        val agoText = ago(lastViewedAt, nowMs) ?: l10n.t(Common.unknown)
        return l10n.t(Settings.shareViewedCountLast, mapOf("count" to viewCount, "ago" to agoText))
    }
    fun kindWord(kind: String, l10n: OrbitL10n = en) = when (kind) {
        "SESSION" -> l10n.t(Settings.sharedLinksKindSession)
        "TASK" -> l10n.t(Settings.sharedLinksKindTask)
        "PROJECT" -> l10n.t(Settings.sharedLinksKindProject)
        "WIKI" -> l10n.t(Settings.sharedLinksKindWiki)
        "ASK" -> l10n.t(Settings.sharedLinksKindAsk)
        "PREVIEW" -> l10n.t(Settings.sharedLinksKindPreview)
        else -> kind
    }

    private val taskStatusKey = mapOf(
        "DONE" to Common.statusDone,
        "IN_PROGRESS" to Common.statusInProgress,
        "OPEN" to Common.statusOpen,
        "FAILED" to Common.statusFailed,
        "CANCELLED" to Common.statusCancelled,
    )
    private val projectStatusKey = mapOf(
        "OPEN" to Common.statusOpen,
        "DONE" to Common.statusCompleted,
        "CANCELLED" to Common.statusCancelled,
    )
    /** SharedLinksList.whereLine: where the shared thing stands, or why the link stopped. A wiki and an assistant conversation have no status. */
    fun whereLine(link: JsonObject, l10n: OrbitL10n = en): String {
        val kind = kindWord(link.text("kind"), l10n)
        val root = link.obj("root") ?: JsonObject(emptyMap())
        return when (link.text("state")) {
            "PAUSED" -> l10n.t(Settings.sharedLinksPausedDetail)
            "ENDED" -> {
                val word = if (link.str("stateReason") == "EXPIRED") l10n.t(Settings.sharedLinksExpiredWord)
                else l10n.t(Settings.sharedLinksTurnedOffWord)
                "$kind · " + (shortDate(link.str("revokedAt") ?: link.str("expiresAt"), l10n = l10n)?.let { "$word $it" } ?: word)
            }
            else -> when (link.text("kind")) {
                "PREVIEW" -> root.int("port")?.let { "$kind · ${l10n.t(Settings.shareLayerPreviewPort, mapOf("port" to "$it"))}" } ?: kind
                "WIKI", "ASK" -> kind
                "TASK" -> "$kind · " + root.text("status").let { taskStatusKey[it]?.let(l10n::t) ?: it }
                "PROJECT" -> "$kind · " + root.text("status").let { projectStatusKey[it]?.let(l10n::t) ?: it }
                else -> {
                    val key = when (root.str("lifecycleState")?.uppercase()) {
                        "COMPLETED", "ARCHIVED" -> Common.statusCompleted
                        "TRASH" -> Common.statusTrash
                        "OPEN" -> Common.statusOpen
                        else -> if (root.str("completedAt") == null) Common.statusOpen else Common.statusCompleted
                    }
                    val label = l10n.t(key)
                    "$kind · " + if (key == Common.statusCompleted) shortDate(root.str("completedAt"), l10n = l10n)?.let { "$label $it" } ?: label else label
                }
            }
        }
    }

    fun turnedOff(count: Int, l10n: OrbitL10n = en) =
        l10n.t(Settings.sharedLinksTurnedOffCount, mapOf("count" to count))

    data class Layer(val key: String?, val name: String, val detail: String, val count: String?, val on: Boolean, val nested: Boolean,
                     val idle: Boolean, val warns: Boolean) { val editable get() = key != null && !idle }

    /** SharePanel.layers: the layers a kind shares, each on unless turned off, nested ones idle under an off parent. */
    fun layers(kind: String, include: JsonObject, counts: JsonObject?, l10n: OrbitL10n = en): List<Layer> {
        fun on(key: String?) = key == null || include.bool(key) != false
        val risk = l10n.t(Settings.shareConversationsRisk)
        val always = l10n.t(Settings.shareAlways)
        val comments = counts?.let { c ->
            val parts = mutableListOf(l10n.t(Settings.shareCountComments, mapOf("count" to (c.int("comments") ?: 0))))
            val files = c.int("files") ?: 0
            if (files > 0) parts += l10n.t(Settings.shareCountFiles, mapOf("count" to files))
            parts.joinToString(" · ")
        }
        val specs: List<Layer> = when (kind) {
            "SESSION" -> listOf(
                Layer(null, l10n.t(Settings.shareLayerMessages), l10n.t(Settings.shareLayerMessagesDetail),
                    counts?.let { l10n.t(Settings.shareCountMessages, mapOf("count" to (it.int("messages") ?: 0))) }, true, false, false, false),
                Layer("toolOutput", l10n.t(Settings.shareLayerToolOutput), l10n.t(Settings.shareLayerToolOutputDetail),
                    counts?.let { l10n.t(Settings.shareCountCalls, mapOf("count" to (it.int("toolCalls") ?: 0))) }, true, false, false, false),
            )
            "TASK" -> listOf(
                Layer(null, l10n.t(Settings.shareLayerOverview), l10n.t(Settings.shareLayerOverviewTaskDetail),
                    counts?.let { always }, true, false, false, false),
                Layer("commentsAndFiles", l10n.t(Settings.shareLayerCommentsFiles), l10n.t(Settings.shareLayerCommentsFilesDetail),
                    comments, true, false, false, false),
                Layer("conversations", l10n.t(Settings.shareLayerConversations), risk,
                    counts?.let { l10n.t(Settings.shareCountTranscripts, mapOf("count" to (it.int("transcripts") ?: 0))) }, true, false, false, true),
            )
            // The home and its documents, always; Footnotes says what a footnote shows, then the fixed risk sentence.
            "WIKI" -> listOf(
                Layer(null, l10n.t(Settings.shareLayerDocuments), l10n.t(Settings.shareLayerDocumentsDetail),
                    counts?.let { l10n.t(Settings.shareCountDocuments, mapOf("count" to (it.int("documents") ?: 0))) }, true, false, false, false),
                Layer("footnotes", l10n.t(Settings.shareLayerFootnotes), "${l10n.t(Settings.shareFootnotesDetail)} $risk",
                    counts?.let { l10n.t(Settings.shareCountFootnotes, mapOf("count" to (it.int("footnotes") ?: 0))) }, true, false, false, true),
            )
            "ASK" -> listOf(
                Layer(null, l10n.t(Settings.shareLayerAsk), l10n.t(Settings.shareLayerAskDetail),
                    counts?.let { l10n.t(Settings.shareCountMessages, mapOf("count" to (it.int("messages") ?: 0))) }, true, false, false, false),
            )
            else -> {
                val runs = counts?.int("runs") ?: 0
                val hasCoord = (counts?.int("transcripts") ?: 0) > runs
                val convDetail = if (counts == null) risk else {
                    val prefix = l10n.t(if (hasCoord) Settings.shareCountRunsCoordinator else Settings.shareCountRuns, mapOf("count" to runs))
                    "$prefix. $risk"
                }
                listOf(
                    Layer(null, l10n.t(Settings.shareLayerOverview), l10n.t(Settings.shareLayerOverviewProjectDetail),
                        counts?.let { always }, true, false, false, false),
                    Layer("taskPages", l10n.t(Settings.shareLayerTaskPages), l10n.t(Settings.shareLayerTaskPagesDetail),
                        counts?.let { l10n.t(Settings.shareCountTasks, mapOf("count" to (it.int("tasks") ?: 0))) }, true, false, false, false),
                    Layer("commentsAndFiles", l10n.t(Settings.shareLayerCommentsFiles), l10n.t(Settings.shareLayerCommentsFilesDetail),
                        comments, true, true, false, false),
                    Layer("conversations", l10n.t(Settings.shareLayerConversations), convDetail,
                        counts?.let { l10n.t(Settings.shareCountTranscripts, mapOf("count" to (it.int("transcripts") ?: 0))) }, true, true, false, true),
                )
            }
        }
        return specs.map { spec ->
            val isOn = on(spec.key)
            val idle = spec.nested && include.bool("taskPages") == false
            spec.copy(on = isOn, idle = idle, warns = spec.warns && isOn && !idle)
        }
    }
}

/** SharedLinksSettingsPage: every public link this account has made, by where it stands. An active link's row opens its Share page
 * ([open]); a copy icon stays out, and the rest is in its ⋯, Turn off… last and in red (web board docs/mocks/share-links/13-row-buttons). */
@Composable
fun SharingSettings(api: ManagementApi, revision: Long, open: (OrbitRoute) -> Unit) {
    val l10n = LocalOrbitL10n.current
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val notice = remember { Notice() }
    val now = rememberNow(60_000)
    var links by remember(api) { mutableStateOf<List<JsonObject>?>(null) }
    var failure by remember(api) { mutableStateOf<String?>(null) }
    var tab by rememberSaveable { mutableStateOf("ACTIVE") }
    var turnOff by remember { mutableStateOf<JsonObject?>(null) }
    suspend fun load() {
        try { links = sharingLinks(api); failure = null }
        catch (e: CancellationException) { throw e } catch (e: Exception) { failure = personalFailure(e) }
    }
    LaunchedEffect(api, revision, rememberResumed()) { load() }
    Box(Modifier.fillMaxSize()) {
        Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp), verticalArrangement = Arrangement.spacedBy(10.dp)) {
            val all = links.orEmpty()
            SingleChoiceSegmentedButtonRow(Modifier.fillMaxWidth()) {
                listOf(
                    "ACTIVE" to l10n.t(Settings.sharedLinksTabActive),
                    "PAUSED" to l10n.t(Settings.sharedLinksTabPaused),
                    "ENDED" to l10n.t(Settings.sharedLinksTabEnded),
                ).forEachIndexed { index, (state, label) ->
                    SegmentedButton(selected = tab == state, onClick = { tab = state }, shape = SegmentedButtonDefaults.itemShape(index, 3)) {
                        Text("$label ${all.count { it.text("state") == state }}")
                    }
                }
            }
            Text(l10n.t(Settings.sharedLinksSubtitle), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            when {
                links == null && failure != null -> {
                    Text("${l10n.t(Settings.sharedLinksCouldNotLoad)} $failure", color = Ink.muted)
                    TextButton(onClick = { scope.launch { load() } }) { Text(l10n.t(Common.retry)) }
                }
                links == null -> CircularProgressIndicator(Modifier.align(Alignment.CenterHorizontally))
                else -> {
                    failure?.let { Text("${l10n.t(Settings.sharedLinksCouldNotLoad)} $it", color = Ink.red, style = MaterialTheme.typography.labelMedium) }
                    val shown = all.filter { it.text("state") == tab }
                    if (shown.isEmpty()) Text(when (tab) {
                        "ACTIVE" -> l10n.t(Settings.sharedLinksEmptyActive)
                        "PAUSED" -> l10n.t(Settings.sharedLinksEmptyPaused)
                        else -> l10n.t(Settings.sharedLinksEmptyEnded)
                    }, color = Ink.muted)
                    shown.forEach { link -> key(link.text("id")) {
                        HorizontalDivider()
                        val title = link.obj("root")?.str("title") ?: ShareCopy.kindWord(link.text("kind"), l10n)
                        val active = link.text("state") == "ACTIVE"
                        val opens = active && link.text("kind") != "PREVIEW"
                        val url = if (active) (if (link.text("kind") == "PREVIEW") link.obj("root")?.str("url") else null)
                            ?: sharingPublicUrl(api.handle.account.server, link.text("token")) else null
                        fun copy() { url?.let { copyText(context, l10n.t(Settings.sharePublicLinkInput), it); notice.show(l10n.t(Settings.sharedLinksLinkCopied)) } }
                        fun settings() { open(OrbitRoute(Destination.SETTINGS, "share", recordId = "${link.text("kind")}:${link.obj("root")?.str("id")}")) }
                        var menu by remember { mutableStateOf(false) }
                        Row(Modifier.fillMaxWidth().then(if (opens) Modifier.clickable { settings() } else Modifier).padding(vertical = 4.dp),
                            verticalAlignment = Alignment.CenterVertically) {
                            Column(Modifier.weight(1f), verticalArrangement = Arrangement.spacedBy(3.dp)) {
                                Text(title, maxLines = 2)
                                Text(ShareCopy.whereLine(link, l10n), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                                Text(ShareCopy.viewsLine(link.int("viewCount") ?: 0, link.str("lastViewedAt"), now, l10n), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
                            }
                            if (url != null) IconButton(onClick = { copy() }) {
                                Icon(painterResource(R.drawable.ic_copy), l10n.t(Settings.sharedLinksCopyLinkTitle), Modifier.size(18.dp), tint = Ink.muted)
                            }
                            if (sharingCanTurnOff(link)) Box {
                                TextButton(onClick = { menu = true }) {
                                    Text("⋯", Modifier.clearAndSetSemantics { contentDescription = l10n.t(Settings.moreForItem, mapOf("title" to title)) })
                                }
                                OrbitDropdownMenu(menu, { menu = false }) {
                                    if (url != null) {
                                        DropdownMenuItem(text = { Text(l10n.t(Settings.sharedLinksCopyLinkTitle)) }, onClick = { menu = false; copy() })
                                        DropdownMenuItem(text = { Text(l10n.t(Settings.sharedLinksShareLinkTitle)) }, onClick = {
                                            menu = false
                                            context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain").putExtra(Intent.EXTRA_TEXT, url), null))
                                        })
                                        if (opens) DropdownMenuItem(text = { Text(l10n.t(Settings.sharedLinksSettingsMenu)) }, onClick = { menu = false; settings() })
                                        OrbitMenuDivider()
                                    }
                                    DropdownMenuItem(text = { Text(l10n.t(Settings.sharedLinksTurnOffMenu), color = Ink.red) }, onClick = { menu = false; turnOff = link })
                                }
                            }
                            if (opens) Icon(painterResource(R.drawable.ic_chevron_forward), null, Modifier.size(14.dp), tint = Ink.muted)
                        }
                    } }
                }
            }
        }
        notice.Host(Modifier.align(Alignment.BottomCenter))
    }
    turnOff?.let { link ->
        AlertDialog(onDismissRequest = { turnOff = null },
            title = { Text(l10n.t(Settings.sharedLinksTurnOffTitle)) },
            text = { Text(l10n.t(Settings.sharedLinksTurnOffDetail)) },
            confirmButton = { TextButton(onClick = {
                turnOff = null
                scope.launch {
                    try {
                        val count = (api.post("share-links/turn-off", buildJsonObject { put("shareLinkIds", JsonArray(listOf(JsonPrimitive(link.text("id"))))) })
                            as? JsonObject)?.int("count") ?: 1
                        notice.show(ShareCopy.turnedOff(count, l10n)); load()
                    } catch (e: CancellationException) { throw e }
                    catch (e: Exception) { notice.show(l10n.t(Settings.sharedLinksCouldNotTurnOff, mapOf("reason" to personalFailure(e)))) }
                }
            }) { Text(l10n.t(Settings.sharedLinksTurnOff), color = Ink.red) } },
            dismissButton = { TextButton(onClick = { turnOff = null }) { Text(l10n.t(Common.cancel)) } })
    }
}

/** The share sheet as a page of its own (the reader's Share, and the API a task/project page calls). */
@Composable
fun ShareResourceSettings(api: ManagementApi, revision: Long, kind: String, id: String) {
    val l10n = LocalOrbitL10n.current
    Column(Modifier.fillMaxSize().verticalScroll(rememberScrollState()).padding(16.dp)) {
        Text(ShareCopy.title(kind, l10n), style = MaterialTheme.typography.titleLarge)
        ShareResourcePanel(api, revision, kind, id, fresh = rememberLiveFor(api).second)
    }
}

/** The account's live connection, as (invalidation revision, current): while it is not current nothing tells a panel what a link became meanwhile. */
@Composable
private fun rememberLiveFor(api: ManagementApi): Pair<Long, Boolean> {
    val app = LocalContext.current.applicationContext as? OrbitApplication ?: return 0L to true
    val live by app.realtime.state.collectAsState()
    return if (live.handle === api.handle) live.invalidationRevision to live.directoryFresh else 0L to false
}

/** The directory's session Share dialog hosts the same panel, on the signed-in account's own handle, with People who can reply
 * ([SessionGuestsSection]) given where and how the agent runs a guest's message ([guests]). */
@Composable
fun SessionSharePanel(sessionId: String, guests: SessionGuestContext? = null) {
    val app = LocalContext.current.applicationContext as OrbitApplication
    val handle = (app.session.state.collectAsState().value as? AuthState.SignedIn)?.handle ?: return
    val api = remember(handle) { ManagementApi(app.session, handle, app.processScope) }
    LiveSharePanel(api, "SESSION", sessionId, guests = guests)
}

/** The panel on the account's live connection, for a page's own Share dialog: a task's or a project's ⋯ → Share…. */
@Composable
fun LiveSharePanel(api: ManagementApi, kind: String, id: String, changed: (JsonObject) -> Unit = {}, guests: SessionGuestContext? = null) {
    val (revision, fresh) = rememberLiveFor(api)
    ShareResourcePanel(api, revision, kind, id, fresh, guests, changed)
}

/**
 * SharePanel: access, the link, what it includes, when it stops, and how often it was opened. [changed] hears the
 * server's answer to every read and change, as `{link, counts}`, so a page that says whether its link is live says what the server does.
 * A session's panel given [guests] also carries People who can reply (docs/session-guests-design.md §3), last, under Access or under
 * the link's sections while one is open, as web `ShareModal` places it.
 */
@Composable
fun ShareResourcePanel(api: ManagementApi, revision: Long, kind: String, id: String, fresh: Boolean = true,
                       guests: SessionGuestContext? = null, changed: (JsonObject) -> Unit = {}) {
    val l10n = LocalOrbitL10n.current
    val people = guests?.takeIf { kind == "SESSION" }
    val path = remember(kind, id) { sharingPath(kind, id) }
    val scope = rememberCoroutineScope()
    val context = LocalContext.current
    val now = rememberNow(60_000)
    var link by remember(path) { mutableStateOf<JsonObject?>(null) }
    var counts by remember(path) { mutableStateOf<JsonObject?>(null) }
    var loaded by remember(path) { mutableStateOf(false) }
    var loadFailure by remember(path) { mutableStateOf<String?>(null) }
    var failure by remember(path) { mutableStateOf<String?>(null) }
    var pending by remember(path) { mutableStateOf<Map<String, Boolean>>(emptyMap()) }
    var expiryChoice by remember(path) { mutableStateOf<String?>(null) }
    var confirmingOff by remember(path) { mutableStateOf(false) }
    var copied by remember(path) { mutableStateOf(false) }
    var busy by remember(path) { mutableStateOf(false) }
    // Writes need a read that held and a live connection, as the directory's own Share did (fresh && !busy).
    val writable = fresh && !busy
    val report by rememberUpdatedState(changed)
    fun answered() = report(buildJsonObject { put("link", link ?: JsonNull); counts?.let { put("counts", it) } })
    fun open(value: JsonObject?) = value?.takeIf { it.text("state") != "ENDED" }
    suspend fun load() {
        try {
            val read = sharingRead(api.get(path), kind, id)
            link = open(read["link"] as? JsonObject); counts = read["counts"] as? JsonObject; loaded = true; loadFailure = null
            answered()
        } catch (e: CancellationException) { throw e } catch (e: Exception) { loadFailure = personalFailure(e) }
    }
    fun save(body: JsonObject, rollback: () -> Unit = {}) {
        busy = true; failure = null
        scope.launch {
            try {
                link = open(api.put(path, body).jsonObject.let { (it["link"] as? JsonObject) ?: it.takeIf { o -> "token" in o } }); pending = emptyMap()
                answered()
            }
            catch (e: CancellationException) { throw e } catch (e: Exception) { pending = emptyMap(); rollback(); failure = personalFailure(e) }
            finally { busy = false }
        }
    }
    LaunchedEffect(path, revision, rememberResumed()) { load() }
    LaunchedEffect(copied) { if (copied) { delay(1_500); copied = false } }
    Column(verticalArrangement = Arrangement.spacedBy(10.dp)) {
        // As iOS: a read that failed, the first or a later one, shows why and Retry, and nothing to change.
        loadFailure?.let {
            Text("${l10n.t(Settings.shareCouldNotLoad)} $it", color = Ink.muted)
            TextButton(onClick = { scope.launch { load() } }) { Text(l10n.t(Common.retry)) }
            return@Column
        }
        if (!loaded) { CircularProgressIndicator(Modifier.size(24.dp)); return@Column }
        if (!fresh) Text(l10n.t(Settings.shareNotCurrent), style = MaterialTheme.typography.bodySmall, color = Ink.amber)
        Text(l10n.t(Settings.shareAccess), style = MaterialTheme.typography.titleMedium)
        listOf(false to l10n.t(Settings.shareOnlyYou), true to l10n.t(Settings.shareAnyoneWithLink)).forEach { (public, label) ->
            Row(Modifier.fillMaxWidth().selectable(selected = (link != null) == public, enabled = writable, role = Role.RadioButton) {
                if (public && link == null) save(JsonObject(emptyMap())) else if (!public && link != null) confirmingOff = true
            }.padding(vertical = 4.dp), verticalAlignment = Alignment.CenterVertically) {
                RadioButton(selected = (link != null) == public, onClick = null); Spacer(Modifier.width(8.dp)); Text(label)
            }
        }
        Text(
            if (link != null) ShareCopy.publicDetail(kind, l10n)
            else if (people != null) l10n.t(Settings.sharePrivateWithGuestsDetail)
            else l10n.t(Settings.sharePrivateDetail),
            style = MaterialTheme.typography.bodySmall,
            color = Ink.muted,
        )
        failure?.let { Text(it, color = Ink.red, style = MaterialTheme.typography.labelMedium) }
        link?.let { current ->
            val url = sharingPublicUrl(api.handle.account.server, current.text("token"))
            SelectionContainer { Text(url, style = MaterialTheme.typography.bodySmall) }
            FlowRow(horizontalArrangement = Arrangement.spacedBy(8.dp)) {
                OutlinedButton(onClick = { copyText(context, l10n.t(Settings.sharePublicLinkInput), url); copied = true }) {
                    Text(if (copied) l10n.t(Settings.shareCopied) else l10n.t(Settings.sharedLinksCopyLinkTitle))
                }
                OutlinedButton(onClick = { context.startActivity(Intent.createChooser(Intent(Intent.ACTION_SEND).setType("text/plain")
                    .putExtra(Intent.EXTRA_TEXT, url), null)) }) { Text(l10n.t(Settings.sharedLinksShareLinkTitle)) }
            }
            Text(l10n.t(Settings.shareIncludes), style = MaterialTheme.typography.titleMedium)
            val include = JsonObject((current.obj("include") ?: JsonObject(emptyMap())) + pending.mapValues { JsonPrimitive(it.value) })
            ShareCopy.layers(kind, include, counts, l10n).forEach { layer ->
                Row(Modifier.fillMaxWidth().padding(start = if (layer.nested) 16.dp else 0.dp, top = 4.dp, bottom = 4.dp)
                    .let { if (layer.key != null) it.toggleable(layer.on, enabled = layer.editable && writable, role = Role.Switch) { on ->
                        pending = pending + (layer.key to on); save(buildJsonObject { put("include", buildJsonObject { put(layer.key, on) }) })
                    } else it }, verticalAlignment = Alignment.CenterVertically) {
                    Column(Modifier.weight(1f)) {
                        Text(layer.name, color = if (layer.idle) Ink.muted else MaterialTheme.colorScheme.onSurface)
                        Text(layer.detail, style = MaterialTheme.typography.bodySmall, color = if (layer.warns) Ink.amber else Ink.muted)
                        layer.count?.let { Text(it, style = MaterialTheme.typography.labelMedium, color = Ink.muted) }
                    }
                    if (layer.key != null) Switch(checked = layer.on, onCheckedChange = null, enabled = layer.editable && writable)
                }
            }
            Text(l10n.t(Settings.shareUpdates), style = MaterialTheme.typography.titleMedium)
            Text(l10n.t(Settings.shareLiveLine), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            Text(l10n.t(Settings.shareExpires), style = MaterialTheme.typography.titleMedium)
            val until = ShareCopy.shortDate(current.str("expiresAt"), l10n = l10n)?.let {
                l10n.t(Settings.shareUntilDate, mapOf("date" to it))
            }
            val selection = expiryChoice ?: if (current.str("expiresAt") != null) "until" else "never"
            val options = listOf(
                "never" to l10n.t(Settings.accessTokensExpiryNever),
                "1" to l10n.t(Settings.shareExpiry1Day),
                "7" to l10n.t(Settings.shareExpiry7Days),
                "30" to l10n.t(Settings.shareExpiry30Days),
            ) + if (selection == "until" && until != null) listOf("until" to until) else emptyList()
            var expanded by remember { mutableStateOf(false) }
            Box {
                OutlinedButton(onClick = { expanded = true }, enabled = writable) {
                    Text(options.firstOrNull { it.first == selection }?.second ?: l10n.t(Settings.accessTokensExpiryNever))
                }
                OrbitDropdownMenu(expanded, { expanded = false }) {
                    options.filter { it.first != "until" }.forEach { (value, label) ->
                        DropdownMenuItem(text = { Text(label) }, trailingIcon = if (value == selection) { { Text("✓") } } else null, onClick = {
                            expanded = false
                            val before = expiryChoice
                            expiryChoice = value
                            save(sharingExpiry(value.toIntOrNull())) { expiryChoice = before }
                        })
                    }
                }
            }
            if (selection != "until") ShareCopy.shortDate(current.str("expiresAt"), l10n = l10n)?.let {
                Text(l10n.t(Settings.shareStopsWorkingDate, mapOf("date" to it)), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
            }
            Text(ShareCopy.viewsLine(current.int("viewCount") ?: 0, current.str("lastViewedAt"), now, l10n), style = MaterialTheme.typography.bodySmall, color = Ink.muted)
        }
        people?.let { HorizontalDivider(); SessionGuestsSection(api, id, it) }
    }
    if (confirmingOff) AlertDialog(onDismissRequest = { confirmingOff = false },
        title = { Text(l10n.t(Settings.sharedLinksTurnOffTitle)) },
        text = { Text(l10n.t(Settings.sharedLinksTurnOffDetail)) },
        confirmButton = { TextButton(enabled = writable, onClick = {
            confirmingOff = false; busy = true; failure = null
            scope.launch {
                try { api.delete(path); link = null; expiryChoice = null; pending = emptyMap(); answered() }
                catch (e: CancellationException) { throw e } catch (e: Exception) { failure = personalFailure(e) }
                finally { busy = false }
            }
        }) { Text(l10n.t(Settings.sharedLinksTurnOff), color = Ink.red) } },
        dismissButton = { TextButton(onClick = { confirmingOff = false }) { Text(l10n.t(Common.cancel)) } })
}
