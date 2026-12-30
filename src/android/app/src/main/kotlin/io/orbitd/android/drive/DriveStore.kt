package io.orbitd.android.drive

import android.graphics.Bitmap
import android.util.LruCache
import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import io.orbitd.android.OrbitApplication
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.drive.DriveApi
import io.orbitd.android.core.drive.DriveLogic
import io.orbitd.android.core.drive.DriveShareLink
import io.orbitd.android.core.drive.DriveSync
import io.orbitd.android.core.drive.DriveUploadQueue
import io.orbitd.android.core.drive.DriveWriter
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Drive
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.core.protocol.ProtocolException
import io.orbitd.android.navigation.ObjectId
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.launch

/**
 * What the Drive pages share for one signed-in account, kept for the process (the uploads outlive the page): whether the drawer
 * has the row, the sessions' titles that name a writer, each subfolder's count, the files' share links, the agents' syncs and the
 * owner's upload queue. The page's own folder, Trash and Storage reads are the pages' own.
 */
class DriveStore private constructor(val app: OrbitApplication, val handle: SessionHandle, private val scope: CoroutineScope) {
    val api = DriveApi(app.session, handle)
    val uploads: DriveUploadQueue get() = DriveUploads.queue(app, handle)
    val l10n: OrbitL10n get() = app.l10nStore.l10n

    /** The capabilities read: null until it has finished; then whether the drawer shows Drive. */
    var shown by mutableStateOf<Boolean?>(null)
        private set

    /** Sessions' titles by canonical id, for "Agent in <session>"; "" while reading or unreadable. */
    val titles = mutableStateMapOf<String, String>()
    /** Each subfolder's count of entries, read after its folder (the board's "14 items"). */
    val counts = mutableStateMapOf<String, Int>()
    /** The drive files' open links. */
    val links = mutableStateListOf<DriveShareLink>()
    /** The agents' syncs, minus those whose finished rows were cleared here. */
    val syncs = mutableStateListOf<DriveSync>()
    val syncRates = mutableStateMapOf<String, Double>()
    private val cleared = mutableSetOf<String>()
    /** Set by the upload notification's Show: the next Drive page opens its uploads sheet. */
    var showUploads by mutableStateOf(false)
    /** A folder is in ⋮ → Select: the chat's round button steps aside for the Move and Trash bar. */
    var selecting by mutableStateOf(false)
    /** ⋮ → Sort by, kept between launches (the iPhone keeps its own). */
    private val preferences = app.getSharedPreferences("orbit.drive", android.content.Context.MODE_PRIVATE)
    var sort by mutableStateOf(DriveLogic.Sort.of(preferences.getString("sort", null)))
        private set

    fun sortBy(key: DriveLogic.SortKey) {
        sort = sort.picking(key)
        preferences.edit().putString("sort", sort.raw).apply()
    }

    /** A video's page is up: the player has the whole page, and the chat's round button stays off it (owner 12-03). */
    var videoOpen by mutableStateOf(false)
    /** Bumped after every write a page made, so every page showing re-reads. */
    var revision by mutableStateOf(0)
        private set

    val thumbnails = object : LruCache<String, Bitmap>(24 * 1024 * 1024) {
        override fun sizeOf(key: String, value: Bitmap) = value.byteCount
    }

    fun changed() { revision++ }

    /** The Drive chat: its chats, their changes and the sheet (DriveChat.kt). A change it makes or undoes re-reads the pages. */
    val chat = DriveChats(app, handle, scope) { changed() }

    /** `GET /auth/capabilities`, once per sign-in: a server from before the switch, or a failed read, counts as on. */
    fun loadCapability() {
        if (shown != null) return
        scope.launch {
            shown = try { DriveLogic.shown(read = true, enabled = api.driveEnabled()) }
            catch (e: ApiError) { DriveLogic.shown(read = true, enabled = null, failed = true) }
            catch (e: Exception) { if (e is kotlinx.coroutines.CancellationException) throw e; true }
        }
    }

    /** The writer's name: "You", "Agent in <session>", "An agent on Orbit Cloud"; reads the session's title once. */
    fun writerName(writer: DriveWriter, l10n: OrbitL10n = this.l10n): String {
        val session = DriveLogic.writerSession(writer)
        val key = session?.let { ObjectId.canonical(it) ?: it }
        if (key != null && key !in titles) {
            titles[key] = ""
            scope.launch { api.sessionTitle(session)?.let { titles[key] = it } }
        }
        return DriveLogic.writerText(writer, key?.let { titles[it] }?.takeIf { it.isNotEmpty() }, l10n)
    }

    fun readCounts(folders: List<String>) {
        val missing = folders.filter { it !in counts }.take(60)
        if (missing.isEmpty()) return
        scope.launch { missing.forEach { id -> runCatching { api.folder(id) }.getOrNull()?.let { counts[id] = it.entries.size } } }
    }

    fun loadLinks() {
        scope.launch { runCatching { api.shareLinks() }.getOrNull()?.let { links.clear(); links.addAll(it) } }
    }

    fun linkOf(entryId: String): DriveShareLink? = links.firstOrNull { ObjectId.same(it.root.id, entryId) && it.state == "ACTIVE" }

    /** Read the agents' syncs again; called every few seconds while a Drive page is up. */
    suspend fun readSyncs() {
        val read = runCatching { api.syncs() }.getOrNull() ?: return
        val before = syncs.associateBy { it.id }
        read.forEach { now -> DriveLogic.syncRate(before[now.id], syncRates[now.id], now)?.let { syncRates[now.id] = it } ?: syncRates.remove(now.id) }
        val shownNow = read.filterNot { it.id in cleared && !it.running }
        if (shownNow != syncs.toList()) { syncs.clear(); syncs.addAll(shownNow) }
    }

    /** Clear finished: the owner's finished uploads and the ended syncs' rows. */
    fun clearFinished() {
        uploads.clearFinished()
        cleared += syncs.filterNot { it.running }.map { it.id }
        syncs.removeAll { !it.running }
    }

    /** What a refusal says, in the server's words where it gave some. [message] is a localized "Couldn't …" phrase. */
    fun failure(message: String, error: Throwable, l10n: OrbitL10n = this.l10n): String = when (error) {
        is ApiError -> error.messages.firstOrNull()?.takeIf { it.isNotBlank() }
            ?: l10n.t(Drive.errorWithStatus, mapOf("message" to message, "status" to error.status))
        is ProtocolException -> l10n.t(Drive.errorProtocol, mapOf("message" to message))
        else -> l10n.t(Drive.errorNetwork, mapOf("message" to message))
    }

    companion object {
        private var stores = mutableMapOf<SessionHandle, DriveStore>()
        fun of(app: OrbitApplication, handle: SessionHandle): DriveStore = synchronized(this) {
            stores.keys.filter { it !== handle }.forEach { stores.remove(it) }
            stores.getOrPut(handle) { DriveStore(app, handle, app.processScope) }
        }
    }
}
