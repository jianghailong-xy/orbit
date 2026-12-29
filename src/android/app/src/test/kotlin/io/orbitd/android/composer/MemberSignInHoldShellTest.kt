package io.orbitd.android.composer

import androidx.compose.ui.semantics.SemanticsProperties
import androidx.compose.ui.semantics.getOrNull
import androidx.compose.ui.test.*
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.*
import org.junit.Test

/**
 * A team's session held until the member who asked for it signs in on its runner (docs/team-design.md §6.2; board 10's ㊺), on the
 * session page over the controlled server: the server's sentence under "Waiting for a sign-in", the way to that runner for that member
 * alone, and nothing to send again for anybody.
 */
class MemberSignInHoldShellTest : ComposerShellTest() {
    private val rule = "Not signed in to Claude Code on this runner. A session runs only on a login of the member who asked for it, "
    private val theirsToEnd = rule + "never on another member's. It starts once they sign in on the runner's page, or with one of the team's keys."

    private fun held(requester: String, said: String = theirsToEnd) {
        ComposerShell.session = ComposerShell.fields("""{"status":"PENDING","runStatus":"PENDING","runState":"QUEUED","engine":"claude","provider":"claude",
            "requestedById":"$requester","assignedRunnerId":"${ComposerShell.RUNNER}","assignedRunner":{"id":"${ComposerShell.RUNNER}","name":"acme-build","version":"0.1.240"}}""") +
            ("error" to JsonPrimitive(said))
        signIn(); openSession()
        awaitText("Waiting for a sign-in")
        assertEquals(said, compose.onNodeWithTag("session-run-start:body", useUnmergedTree = true).fetchSemanticsNode()
            .config.getOrNull(SemanticsProperties.Text)?.joinToString("") { it.text })
        assertFalse(shows("This run never started"))
        for (kind in listOf("SEND_IT_AGAIN", "START_IT_AGAIN", "OPEN_PROVIDERS", "CHAT_ABOUT_THIS")) assertFalse(kind, has(hasTestTag("session-run-start:$kind")))
    }

    @Test fun theOneWhoAskedGetsToTheRunnersPage() {
        held("u1")
        compose.onNodeWithTag("session-run-start:OPEN_RUNNER").assertTextEquals("Open the runner").performClick()
        await { ComposerShell.calls.any { it.startsWith("GET runners/${ComposerShell.RUNNER}/teams") } }
    }

    @Test fun everybodyElseReadsWhy() { held("u2"); assertFalse(has(hasTestTag("session-run-start:OPEN_RUNNER"))) }

    @Test fun aWaitNoSignInEndsLeadsNowhere() {
        held("u1", rule + "and nobody asked for this one. It starts with one of the team's keys.")
        assertFalse(has(hasTestTag("session-run-start:OPEN_RUNNER")))
    }
}
