package io.orbitd.android.cards

import androidx.compose.ui.test.*
import io.orbitd.android.composer.ComposerShell
import io.orbitd.android.composer.ComposerShellTest
import io.orbitd.android.core.net.ApiResponse
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test

/**
 * The single-task create card in a conversation always offers Create task alone (never a separate
 * Create and start button), posting a plain allow decision without `startAfterCreate`.
 */
class CreateAndStartCardShellTest : ComposerShellTest() {
    private val decision = "POST sessions/${ComposerShell.SESSION}/approvals/ct1/decision"
    @Volatile private var decided = false

    private fun filed(bucket: String, accepts: Boolean = true) {
        val approval = buildJsonObject {
            put("id", "ct1"); put("sessionId", ComposerShell.SESSION); put("toolName", "orbit_task_create"); put("status", "PENDING")
            put("createdAt", "2026-10-09T01:00:00.000Z")
            putJsonObject("input") {
                put("title", "Rotate the signing key"); put("description", "Replace the key the release job signs with.")
                put("completionCriterion", "EVIDENCE_JUDGMENT")
                if (accepts) put("acceptsStartAfterCreate", true)
                putJsonObject("preview") {
                    put("taskCount", 1)
                    listOf("startingNow", "blocked", "needsManualStart", "notDispatchable", "scheduled", "awaitingProjectStart").forEach {
                        put(it, if (it == bucket) 1 else 0)
                    }
                    putJsonArray("lists") { addJsonObject { put("id", "list1"); put("title", "Backlog") } }
                }
            }
        }
        ComposerShell.answers["GET sessions/${ComposerShell.SESSION}/approvals"] = {
            ApiResponse(200, (if (decided) "[]" else "[$approval]").encodeToByteArray())
        }
        ComposerShell.answers[decision] = { decided = true; ApiResponse(200, """{"id":"ct1","status":"ALLOWED"}""".encodeToByteArray()) }
    }
    private fun door(verb: String) = hasTestTag("approval:ct1:$verb")
    private fun sent() = ComposerShell.bodies.single { it.first == decision }.second

    @Test fun manualStartTaskStillOffersCreateTaskAlone() {
        filed("needsManualStart")
        signIn(); openSession()
        await { has(door("CREATE_TASK")) }
        assertTrue(shows("1 needs a manual start"))
        assertFalse(has(hasText("Create and start"), unmerged = true))
        compose.onNode(door("CREATE_TASK")).assertTextEquals("Create task").performScrollTo().performClick()
        await { shows("Allowed · recorded by the server") }
        assertEquals("""{"behavior":"allow"}""", sent())
    }

    @Test fun autoStartTaskOffersCreateTaskAloneWithStartingForecast() {
        filed("startingNow")
        signIn(); openSession()
        await { has(door("CREATE_TASK")) }
        assertTrue(shows("1 starts running within the minute"))
        assertFalse(has(hasText("Create and start"), unmerged = true))
        compose.onNode(door("CREATE_TASK")).performScrollTo().performClick()
        await { shows("Allowed · recorded by the server") }
        assertEquals("""{"behavior":"allow"}""", sent())
    }
}
