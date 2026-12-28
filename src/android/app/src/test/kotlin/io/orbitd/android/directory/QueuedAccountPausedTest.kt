package io.orbitd.android.directory

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Sessions
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** A queued session its paused account holds (`holdReason` ACCOUNT_PAUSED) says Account paused in amber where another hold says On hold,
 * in web's and OrbitKit's words. */
class QueuedAccountPausedTest {
    private val paused = DirectorySession(id = "s", status = "PENDING", runState = "QUEUED", phase = "PENDING", released = false,
        waitingOn = "HOLD", holdReason = "ACCOUNT_PAUSED")

    @Test fun aPausedAccountsHoldIsTheAmberAccountPausedChip() {
        assertEquals(listOf(SessionMark.ACCOUNT_PAUSED), SessionDisplay.marks(paused.displayFacts))
        assertEquals(listOf(SessionMark.ACCOUNT_PAUSED), SessionDisplay.rowMarks(paused.displayFacts))
        assertEquals(emptyList<SessionRowIcon>(), SessionDisplay.rowIcons(paused.displayFacts))
        assertEquals("Account paused", SessionMark.ACCOUNT_PAUSED.word)
        assertEquals(SessionMark.Tone.AMBER, SessionMark.ACCOUNT_PAUSED.tone)
        assertEquals("Queued · Account paused", SessionDisplay.text(paused.displayFacts))
        assertEquals("Account paused", paused.queueWord)
        assertTrue(QueuedAccountPaused.holds(paused))
    }

    @Test fun anyOtherHoldAndAnUnknownReasonStayOnHold() {
        val generic = paused.copy(holdReason = null)
        assertEquals(listOf(SessionMark.ON_HOLD), SessionDisplay.marks(generic.displayFacts))
        assertEquals("On hold", generic.queueWord)
        assertFalse(QueuedAccountPaused.holds(generic))
        assertEquals(listOf(SessionMark.ON_HOLD), SessionDisplay.marks(paused.copy(holdReason = "SOMETHING_NEW").displayFacts))
    }

    @Test fun theCardSaysWebsSentence() {
        assertEquals("The account this session runs on is paused, so this session is waiting. Switch it to another account to continue, " +
            "or resume the account.", QueuedAccountPaused.text(null))
        assertEquals("Work is paused, so this session is waiting. Switch it to another account to continue, or resume Work.",
            QueuedAccountPaused.text("Work"))
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        assertEquals(zh.t(Projects.runnerAccountPausedText, mapOf("account" to "Work")), QueuedAccountPaused.text("Work", zh))
        assertEquals(listOf("Account paused", "Account settings"), OrbitL10n(UiLanguage.EN).let { listOf(QueuedAccountPaused.title(it), QueuedAccountPaused.settings(it)) })
        assertEquals(listOf(zh.t(Sessions.displayAccountPaused), zh.t(Projects.runnerAccountSettings)), listOf(QueuedAccountPaused.title(zh), QueuedAccountPaused.settings(zh)))
    }
}
