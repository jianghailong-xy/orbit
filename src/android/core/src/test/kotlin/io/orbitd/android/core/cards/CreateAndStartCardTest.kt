package io.orbitd.android.core.cards

import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.json.*
import org.junit.Assert.*
import org.junit.Test
import java.time.Instant

/**
 * The single-task create card always offers Create task alone (no Create and start button):
 * whether the task starts automatically is decided when the agent creates it, and Create task
 * always posts a plain allow with no `startAfterCreate` key.
 */
class CreateAndStartCardTest {
    private fun forecast(bucket: String) = buildJsonObject {
        put("taskCount", 1)
        listOf("startingNow", "blocked", "needsManualStart", "notDispatchable", "scheduled", "awaitingProjectStart").forEach {
            put(it, if (it == bucket) 1 else 0)
        }
        put("internalEdges", 0); put("externalEdges", 0)
        putJsonArray("lists") { addJsonObject { put("id", "list1"); put("title", "Backlog") } }
        putJsonArray("tasks") { addJsonObject { put("title", "Rotate the signing key") } }
    }
    private val manual get() = forecast("needsManualStart")
    private val others = listOf("startingNow", "scheduled", "blocked", "notDispatchable", "awaitingProjectStart")

    private fun input(preview: JsonObject?, accepts: Boolean? = true, held: Boolean = false) = buildJsonObject {
        put("title", "Rotate the signing key"); put("description", "Replace the key the release job signs with.")
        put("completionCriterion", "EVIDENCE_JUDGMENT")
        if (held) put("autoRunWhenReady", false)
        preview?.let { put("preview", it) }
        accepts?.let { put("acceptsStartAfterCreate", it) }
    }
    private fun card(tool: String = "orbit_task_create", preview: JsonObject? = manual, status: String = "PENDING",
        expiresAt: String? = null, accepts: Boolean? = true, held: Boolean = false): InteractionCard {
        val source = fixture().obj("snapshot")!!
        val approval = buildJsonObject {
            put("id", "ct1"); put("sessionId", fixture().text("sessionId")); put("toolName", tool)
            put("input", input(preview, accepts, held)); put("status", status); expiresAt?.let { put("expiresAt", it) }
        }
        return cardList(JsonObject(source + ("approvals" to JsonArray(listOf(approval))))).single { it.key == "approval:ct1" }
    }
    private fun body(card: InteractionCard, verb: CardVerb) = CardRequests.build(card, verb).body!!.decodeToString()

    @Test fun singleTaskCreateAlwaysOffersCreateTaskAlone() {
        assertEquals(listOf(CardVerb.CREATE_TASK, CardVerb.CHAT), card().actions)
        assertEquals(listOf(CardVerb.CREATE_TASK, CardVerb.CHAT), card(held = true).actions)
        assertEquals(listOf(CardVerb.CREATE_TASK, CardVerb.CHAT), card(accepts = null).actions)
        assertEquals(listOf(CardVerb.CREATE_TASK, CardVerb.CHAT), card(accepts = false).actions)
        others.forEach { assertEquals(it, listOf(CardVerb.CREATE_TASK, CardVerb.CHAT), card(preview = forecast(it)).actions) }
        assertEquals("no forecast", listOf(CardVerb.CREATE_TASK, CardVerb.CHAT), card(preview = null).actions)
        assertEquals("Create this task?", card().title)
        assertEquals(listOf(CardVerb.CREATE_PROJECT, CardVerb.CHAT), card("orbit_project_create").actions)
        assertEquals(listOf(CardVerb.CREATE_BATCH, CardVerb.CHAT), card("orbit_task_batch").actions)
    }

    @Test fun onlyWhileTheCardIsPendingAndUnexpired() {
        listOf("ALLOWED", "DENIED", "EXPIRED").forEach { assertEquals(it, emptyList<CardVerb>(), card(status = it).actions) }
        assertEquals(emptyList<CardVerb>(), card(expiresAt = Instant.now().minusSeconds(60).toString()).actions)
        assertEquals(listOf(CardVerb.CREATE_TASK, CardVerb.CHAT),
            card(expiresAt = Instant.now().plusSeconds(600).toString()).actions)
    }

    @Test fun createTaskPostsPlainAllowWithNoStartAfterCreate() {
        val c = card()
        val request = CardRequests.build(c, CardVerb.CREATE_TASK)
        assertEquals(HttpMethod.POST, request.method)
        assertEquals(listOf("sessions", fixture().text("sessionId"), "approvals", "ct1", "decision"), request.path)
        for (item in listOf(c, card(preview = forecast("startingNow")), card(preview = null))) {
            assertEquals(item.source.toString(), """{"behavior":"allow"}""", body(item, CardVerb.CREATE_TASK))
        }
        assertEquals("Create task", CardVerb.CREATE_TASK.label)
        cardList().forEach { item -> item.actions.forEach { verb ->
            runCatching { CardRequests.build(item, verb, CardInput(text = "Why")) }.getOrNull()?.body?.decodeToString()?.let {
                assertFalse("${item.key} $verb", Wire.json.parseToJsonElement(it).jsonObject.containsKey("startAfterCreate"))
            }
        } }
    }
    /** The same words on every client: one catalog key. */
    @Test fun theWordsAreTheWebs() {
        ApprovalCopyParity.assertTranslated("Create this task?") { ApprovalWords.title(card(), it) }
    }

    /** Every approval's yes and no says what `CardVerb` says in English, and has Chinese of its own. */
    @Test fun everyApprovalPressIsTranslated() {
        val verbs = cardList().filter { it.key.startsWith("approval:") }.flatMap { it.actions }.toSet() +
            setOf(CardVerb.DELETE_IT, CardVerb.SAVE_CHANGES, CardVerb.CREATE_WORKSPACE, CardVerb.ADD_PROVIDER)
        verbs.forEach { verb -> ApprovalCopyParity.assertTranslated(verb.label) { ApprovalWords.verb(verb, it) } }
        cardList().filter { it.key.startsWith("approval:") }.forEach { assertEquals(it.title, ApprovalWords.title(it)) }
    }
}
