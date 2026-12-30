package io.orbitd.android.directory

import androidx.compose.runtime.*
import io.orbitd.android.OrbitApplication
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.realtime.ConnectionState
import io.orbitd.android.core.realtime.DirectorySnapshot
import io.orbitd.android.i18n.LocalOrbitL10n
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.json.JsonObject
import kotlinx.coroutines.flow.map
import kotlinx.coroutines.flow.distinctUntilChanged
import io.orbitd.android.core.realtime.RealtimeState

/** A04 owns disk/SSE/REST recovery. A05 only projects the current handle's complete snapshot. Every row is decoded on the main thread, so
 * once per list: a connection's steps at a launch change none of them. */
@Composable
fun rememberDirectoryData(app: OrbitApplication, handle: SessionHandle): State<DirectoryData> {
    // Starting from what the store holds now: a first composition with nothing would flash the states of having no rows.
    val l10n = LocalOrbitL10n.current
    val live by remember(app) { app.realtime.state.map { it.directoryFields() }.distinctUntilChanged() }
        .collectAsState(remember(app) { app.realtime.state.value.directoryFields() })
    val trashing by app.trashing.ids.collectAsState()
    val rows = remember(live.directory, trashing, l10n) { directoryRows(live.directory, trashing, l10n) }
    return remember(live, handle, rows, l10n) { mutableStateOf(if (live.handle !== handle) DirectoryData() else directoryState(live, rows, l10n)) }
}

/** The state without what never changes the directory: a streaming delta, and an account event until the read behind it lands. */
internal fun RealtimeState.directoryFields() = copy(session = null, invalidationRevision = 0, accountEvents = emptyMap())

internal fun directoryData(live: RealtimeState, trashing: Set<String> = emptySet(), l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)) =
    directoryState(live, directoryRows(live.directory, trashing, l10n), l10n)

/** One row that does not decode makes the whole directory unreadable. A session on its way to Trash ([trashing], keyed as
 * [TrashingSessions.key]) is in none of the views, whichever read the snapshot came from (A05-9). */
private fun directoryRows(snapshot: DirectorySnapshot?, trashing: Set<String>, l10n: OrbitL10n): DirectoryData {
    fun <T> decode(rows: List<JsonObject>, serializer: DeserializationStrategy<T>) = rows.map { Wire.json.decodeFromJsonElement(serializer, it) }
    return try {
        DirectoryData(workspaces = decode(snapshot?.workspaces.orEmpty(), DirectoryWorkspace.serializer()),
            runners = decode(snapshot?.runners.orEmpty(), DirectoryRunner.serializer()),
            sessions = snapshot?.sessions.orEmpty().mapValues { TrashingSessions.without(decode(it.value, DirectorySession.serializer()), trashing) { s -> s.id } },
            folders = decode(snapshot?.folders.orEmpty(), Folder.serializer()), tags = decode(snapshot?.tags.orEmpty(), Tag.serializer()),
            ready = snapshot != null, runnerRows = snapshot?.runners.orEmpty(), workspaceRows = snapshot?.workspaces.orEmpty())
    } catch (_: Exception) { DirectoryData(error = l10n.t(Sessions.listUnreadable)) }
}

/** [rows] with where the read and the connection stand. */
private fun directoryState(live: RealtimeState, rows: DirectoryData, l10n: OrbitL10n): DirectoryData = if (rows.error != null) rows else rows.copy(
    waitingForConnection = live.directory == null && live.directoryRestored && !live.directoryRefreshing && live.controlConnection == ConnectionState.STOPPED && live.directoryError == null,
    offline = live.directoryRestored && live.controlConnection == ConnectionState.STOPPED,
    fresh = live.directoryFresh, refreshing = live.directoryRefreshing, cached = live.directoryCached,
    openListStatus = live.openListStatus,
    // iOS `AgentsModel.friendly`.
    error = live.directoryError?.let { if (it.httpStatus == 401) SessionListCopy.SESSION_EXPIRED(l10n) else SessionListCopy.REQUEST_FAILED(l10n) })
