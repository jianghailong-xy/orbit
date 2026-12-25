package io.orbitd.android.cards

import androidx.compose.runtime.staticCompositionLocalOf
import io.orbitd.android.core.cards.OwnerRequests
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.realtime.RunEvent
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.reader.string

/**
 * Where the turn telling the asking session one of its requests ended stands (web `ResolutionTurnProgress`). Nobody typed that turn, so it
 * is not drawn in the tray or the queued tail: its request's card says it, on the line under who ended it — waiting, with Send now while a
 * turn runs that can take it, sent into the running turn, or read (docs/mocks/owner-request-ended-turn, option A).
 */
sealed interface ResolutionProgress {
    data class Queued(val sendNow: (() -> Unit)? = null, val sending: Boolean = false) : ResolutionProgress
    data object Steered : ResolutionProgress
    data class Read(val at: String?) : ResolutionProgress
}

/** A turn still on the queue as [resolutionTurns] reads it: its id, whether it is on its way into the running turn, and its words. */
internal data class WaitingTurn(val turnId: String, val steer: Boolean, val content: String)

/**
 * Each request's progress, by its id in either spelling ([key]): read once its echo is in the window, else as it waits on the queue.
 * [steering] and [steered] are the turns a Send now is out for or the server took; [steerOffered], whether a turn is running on an engine
 * that can take one; [steer] sends one.
 */
internal fun resolutionTurns(events: List<RunEvent>, waiting: List<WaitingTurn>, steering: Set<String>, steered: Set<String>,
    steerOffered: Boolean, steer: (String) -> Unit): Map<String, ResolutionProgress> = buildMap {
    events.forEach { event ->
        if (event.type != "user") return@forEach
        OwnerRequests.resolutionTurnRequestId(event.fields.string("text"))?.let { put(key(it), ResolutionProgress.Read(event.ts)) }
    }
    waiting.forEach { turn ->
        val id = OwnerRequests.resolutionTurnRequestId(turn.content)?.let(::key) ?: return@forEach
        if (containsKey(id)) return@forEach
        val canonical = ObjectId.canonical(turn.turnId) ?: turn.turnId
        val sending = canonical in steering
        put(id, if (turn.steer || canonical in steered) ResolutionProgress.Steered
            else ResolutionProgress.Queued(if (steerOffered && !sending) ({ steer(turn.turnId) }) else null, sending))
    }
}

/** A request id as the map is keyed: the UUID the server writes into the turn and the public id the card holds are one key. */
internal fun key(id: String): String = ObjectId.canonical(id) ?: id

internal val LocalResolutionTurns = staticCompositionLocalOf<Map<String, ResolutionProgress>> { emptyMap() }

/** The card's line for one request's turn. */
internal fun ResolutionProgress.line(l10n: OrbitL10n = OrbitL10n(UiLanguage.EN), at: (String) -> String?): String = when (this) {
    is ResolutionProgress.Read -> listOfNotNull(l10n.t(Sessions.ownerRequestProgressRead), this.at?.let(at)).joinToString(" · ")
    ResolutionProgress.Steered -> l10n.t(Sessions.ownerRequestProgressSteered)
    is ResolutionProgress.Queued -> listOfNotNull(l10n.t(Sessions.ownerRequestProgressQueued),
        if (sending) l10n.t(Sessions.ownerRequestProgressSending) else null).joinToString(" · ")
}
