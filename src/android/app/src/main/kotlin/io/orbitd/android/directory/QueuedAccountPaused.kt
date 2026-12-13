package io.orbitd.android.directory

/**
 * A queued session its paused account holds (the server's `holdReason` ACCOUNT_PAUSED): the list's and header's word (the
 * [SessionMark.ACCOUNT_PAUSED] mark), and the warning card above the composer (reader `AccountPausedCard`), which says the account was
 * paused — not a ban, not a full runner — and opens the runner's accounts, where it can be resumed. Every word is web
 * `AccountPausedCard.tsx`'s and OrbitKit `QueuedAccountPaused`'s.
 */
internal object QueuedAccountPaused {
    val TITLE = SessionMark.ACCOUNT_PAUSED.word
    const val SETTINGS = "Account settings"

    /** The card's sentence (web `accountPausedText`). This client does not name the account: it holds no runner's account list. */
    fun text(account: String?): String {
        val who = account ?: "The account this session runs on"
        return "$who is paused, so this session is waiting. Switch it to another account to continue, or resume ${account ?: "the account"}."
    }

    /** Its paused account holds this session: queued, and the server says why it is held (Apple `QueuedAccountPaused.holds`). */
    fun holds(s: DirectorySession): Boolean =
        s.effectiveRunState == RunState.QUEUED && s.waitingOn == "HOLD" && s.holdReason == "ACCOUNT_PAUSED"
}
