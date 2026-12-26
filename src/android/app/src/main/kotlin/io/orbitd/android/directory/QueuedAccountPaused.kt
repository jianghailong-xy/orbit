package io.orbitd.android.directory

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects

/**
 * A queued session its paused account holds (the server's `holdReason` ACCOUNT_PAUSED): the list's and header's word (the
 * [SessionMark.ACCOUNT_PAUSED] mark), and the warning card above the composer (reader `AccountPausedCard`), which says the account was
 * paused — not a ban, not a full runner — and opens the runner's accounts, where it can be resumed. Every word is web
 * `AccountPausedCard.tsx`'s and OrbitKit `QueuedAccountPaused`'s.
 */
internal object QueuedAccountPaused {
    fun title(l10n: OrbitL10n) = SessionMark.ACCOUNT_PAUSED.localizedWord(l10n)
    fun settings(l10n: OrbitL10n) = l10n.t(Projects.runnerAccountSettings)

    /** The card's sentence (web `accountPausedText`). This client does not name the account: it holds no runner's account list. */
    fun text(account: String?, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String =
        account?.let { l10n.t(Projects.runnerAccountPausedText, mapOf("account" to it)) } ?: l10n.t(Projects.runnerAccountPausedTextUnnamed)

    /** Its paused account holds this session: queued, and the server says why it is held (Apple `QueuedAccountPaused.holds`). */
    fun holds(s: DirectorySession): Boolean =
        s.effectiveRunState == RunState.QUEUED && s.waitingOn == "HOLD" && s.holdReason == "ACCOUNT_PAUSED"
}
