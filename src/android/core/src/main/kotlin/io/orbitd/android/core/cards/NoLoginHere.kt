package io.orbitd.android.core.cards

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Sessions

/**
 * Why a team's run waits: the one who asked for it is not signed in there (docs/team-design.md §6.2). A hand copy of @orbit/shared
 * `noLoginHere.ts`: the server stores and sends these sentences in English, the catalogue's own, and a client reads what each names
 * back out of it and says it in the reader's language.
 */
object NoLoginHere {
    /** What such a stored sentence names: the engine, and [key], the sentence it is. */
    data class Named(val engine: String, val key: String) {
        /** Whether it ends once the member who asked for it signs in on the runner. */
        val signInHelps: Boolean get() = key == Sessions.noLoginHereNotTheirs
        fun text(l10n: OrbitL10n): String = l10n.t(key, mapOf("engine" to engine))
    }

    private val keys = listOf(Sessions.noLoginHereNotTheirs, Sessions.noLoginHereNobodyAsked, Sessions.noLoginHereMembersOwn)

    /** [error] as one of those sentences; null for any other. */
    fun of(error: String): Named? = keys.firstNotNullOfOrNull { key ->
        val (before, after) = Named("\u0000", key).text(englishWords).split('\u0000')
        if (error.length > before.length + after.length && error.startsWith(before) && error.endsWith(after))
            Named(error.substring(before.length, error.length - after.length), key) else null
    }

    /** The router's [reason] for leaving a provider out, in the reader's language where it is that whoever asked is not signed in, else as
     * the server wrote it. */
    fun routeReason(reason: String, l10n: OrbitL10n): String {
        val (before, between) = englishWords.t(Sessions.subagentRemovedNotSignedIn, mapOf("engine" to "\u0000", "where" to "\u0000")).split('\u0000')
        // An engine is one word (`claude`), so the first `between` ends it, whatever the machine is called.
        val at = if (reason.startsWith(before)) reason.indexOf(between, before.length) else -1
        if (at <= before.length) return reason
        return l10n.t(Sessions.subagentRemovedNotSignedIn,
            mapOf("engine" to reason.substring(before.length, at), "where" to reason.substring(at + between.length)))
    }
}
