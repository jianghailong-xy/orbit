package io.orbitd.android.directory

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions

// The session list's words for values other files own, in one UI language (OrbitKit `SessionListL10n`). The values keep their English
// words (`word`, `tip`, `label`, a section's title), which tests and identity read; a view draws these.

internal fun SessionDisplayState.localizedWord(l10n: OrbitL10n): String = l10n.t(when (this) {
    SessionDisplayState.QUEUED -> Sessions.displayQueued
    SessionDisplayState.RUNNING -> Sessions.displayRunning
    SessionDisplayState.IDLE -> Sessions.displayIdle
    SessionDisplayState.SANDBOX_QUEUED -> Sessions.displaySandboxQueued
})

internal fun SessionMark.localizedWord(l10n: OrbitL10n): String = l10n.t(when (this) {
    SessionMark.NEEDS_YOU -> Common.needsYou
    SessionMark.FAILED -> Sessions.displayFailed
    SessionMark.RETRYING -> Sessions.displayRetrying
    SessionMark.ON_HOLD -> Sessions.displayOnHold
    SessionMark.ACCOUNT_PAUSED -> Sessions.displayAccountPaused
    SessionMark.RUNNER_UNREACHABLE -> Sessions.displayRunnerUnreachable
    SessionMark.ORBIT_ERROR -> Sessions.failureMarkOrbitError
    SessionMark.LIMIT_REACHED -> Sessions.failureMarkLimitReached
    SessionMark.PROVIDER_UNAVAILABLE -> Sessions.failureMarkProviderUnavailable
    SessionMark.SIGN_IN_NEEDED -> Sessions.failureMarkSignInNeeded
    SessionMark.ACCOUNT_NEEDS_ACTION -> Sessions.failureMarkAccountNeedsAction
    SessionMark.SETUP_NEEDED -> Sessions.failureMarkSetupNeeded
    SessionMark.MESSAGE_REFUSED -> Sessions.failureMarkMessageRefused
    SessionMark.CHECK_FAILED -> Sessions.failureMarkCheckFailed
    SessionMark.WAITING_FOR_PREREQUISITE -> Sessions.failureMarkWaitingForPrerequisite
})

internal fun SessionRowIcon.localizedTip(l10n: OrbitL10n): String = l10n.t(when (this) {
    SessionRowIcon.FAILED -> Sessions.displayFailed
    SessionRowIcon.RETRYING -> Sessions.displayRetrying
    SessionRowIcon.ON_HOLD -> Sessions.displayOnHold
    SessionRowIcon.BACKGROUND -> Sessions.displayBackground
    SessionRowIcon.WILL_RESUME -> Sessions.displayWillResume
})

/** [SessionDisplay.text] as a screen reader hears it: the state word and every mark, null from an older control plane. */
internal fun SessionDisplay.spoken(facts: SessionDisplay.Facts, l10n: OrbitL10n): String? {
    val state = state(facts) ?: return null
    return (listOf(state.localizedWord(l10n)) + marks(facts).orEmpty().map { it.localizedWord(l10n) }).joinToString(", ")
}

internal fun SessionView.localizedLabel(l10n: OrbitL10n): String = l10n.t(when (this) {
    SessionView.OPEN -> Common.statusOpen
    SessionView.COMPLETED -> Common.statusCompleted
    SessionView.TRASH -> Common.statusTrash
})

/** What a session with no title is called. */
internal fun DirectorySession.localizedName(l10n: OrbitL10n): String = title?.takeIf(String::isNotBlank) ?: l10n.t(Sessions.listUntitled)

/** A section's title as it is drawn. [title] is the English one the section is known by; any other (a tag's name) stays itself. */
internal fun sectionTitle(title: String, l10n: OrbitL10n): String = when (title) {
    "Pinned" -> l10n.t(Sessions.listSectionPinned)
    "Needs you" -> l10n.t(Common.needsYou)
    "Working" -> l10n.t(Sessions.listSectionWorking)
    "Today" -> l10n.t(Sessions.listToday)
    "Yesterday" -> l10n.t(Sessions.listYesterday)
    "2–7 days ago" -> l10n.t(Sessions.listDays2To7)
    "8–30 days ago" -> l10n.t(Sessions.listDays8To30)
    "Older" -> l10n.t(Sessions.listOlder)
    else -> title
}
