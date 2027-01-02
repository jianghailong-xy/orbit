package io.orbitd.android.core.assistant

import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.ApiResponse
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.net.RequestAccount
import io.orbitd.android.core.protocol.ProtocolException
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.DeserializationStrategy
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.addJsonObject
import kotlinx.serialization.json.add
import kotlinx.serialization.json.booleanOrNull
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray
import okhttp3.MediaType.Companion.toMediaType
import okhttp3.MultipartBody
import okhttp3.RequestBody.Companion.toRequestBody
import okio.Buffer

/**
 * The assistant's doors (apiserver help/help-ask.controller.ts, at `help/ask`; web lib/help/helpAsk.ts). A refusal is the
 * transport's [io.orbitd.android.core.net.ApiError]; an answer this build cannot read is a [ProtocolException].
 */
class AssistantApi(private val api: OrbitApi, private val handle: SessionHandle) {
    /** `GET /auth/capabilities` → `helpAsk.enabled`: only a server that says so has an assistant. */
    suspend fun enabled(): Boolean {
        val body = decode(get("auth", "capabilities"), JsonObject.serializer())
        return ((body["helpAsk"] as? JsonObject)?.get("enabled") as? JsonPrimitive)?.takeUnless { it.isString }?.booleanOrNull == true
    }

    suspend fun conversations(): List<AssistantRow> = decode(get("help", "ask", "conversations"), AssistantList.serializer()).questions

    suspend fun conversation(askId: String): AssistantConversation = conversation(get("help", "ask", askId))

    /** The first question; answers the new conversation's id. */
    suspend fun ask(content: String, attachmentIds: List<String>): String {
        val made = decode(post("help", "ask", body = buildJsonObject {
            put("content", content)
            put("surface", "drawer")
            attachments(attachmentIds)
        }), JsonObject.serializer())
        return (made["id"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: throw ProtocolException()
    }

    /** A follow-up; answers the conversation, working. */
    suspend fun followUp(askId: String, content: String, attachmentIds: List<String>): AssistantConversation =
        conversation(post("help", "ask", askId, "messages", body = buildJsonObject {
            put("content", content)
            attachments(attachmentIds)
        }))

    // Machine checks: collect, then send what the person read to the assistant, or discard it.

    suspend fun collectChecks(askId: String, machineId: String, items: List<AssistantCheckItem>) {
        post("help", "ask", askId, "checks", body = buildJsonObject {
            put("machineId", machineId)
            putJsonArray("probes") {
                items.forEach { item ->
                    addJsonObject {
                        put("name", item.name)
                        item.engine?.let { put("engine", it) }
                        item.workspaceId?.let { put("workspaceId", it) }
                    }
                }
            }
        })
    }

    suspend fun sendChecks(askId: String, checkId: String): AssistantConversation =
        conversation(post("help", "ask", askId, "checks", checkId, "send"))

    suspend fun discardChecks(askId: String, checkId: String) { post("help", "ask", askId, "checks", checkId, "discard") }

    // A proposed change: each is the person's own press.

    suspend fun approve(askId: String, actionId: String): AssistantConversation =
        conversation(post("help", "ask", askId, "actions", actionId, "approve"))

    suspend fun dismiss(askId: String, actionId: String): AssistantConversation =
        conversation(post("help", "ask", askId, "actions", actionId, "dismiss"))

    /** Undo of an applied setting: the person's own save of the value it replaced. */
    suspend fun saveSetting(key: String, value: JsonElement) {
        api.request(handle, ApiRequest(listOf("users", "me", "preferences"), HttpMethod.PATCH,
            body = buildJsonObject { put(key, value) }.toString().encodeToByteArray())).requireSuccess()
    }

    // Send feedback, and what the admins said about it.

    suspend fun sendFeedback(askId: String, feedbackId: String, kind: String, title: String, report: String, includePage: Boolean,
        attachmentIds: List<String>): AssistantConversation =
        conversation(post("help", "ask", askId, "feedback", feedbackId, body = buildJsonObject {
            put("feedback", kind)
            put("title", title)
            put("report", report)
            put("includePage", includePage)
            attachments(attachmentIds)
        }))

    /** The person's reply to the admins, on the card of a report they sent. */
    suspend fun replyToFeedback(askId: String, feedbackId: String, note: String): AssistantConversation =
        conversation(post("help", "ask", askId, "feedback", feedbackId, "replies", body = buildJsonObject { put("note", note) }))

    /** Send on a reply the assistant drafted, as the person edited it, to the report it is about. */
    suspend fun sendReply(askId: String, replyId: String, note: String, feedbackId: String): AssistantConversation =
        conversation(post("help", "ask", askId, "replies", replyId, body = buildJsonObject {
            put("note", note)
            put("feedbackId", feedbackId)
        }))

    /** The person has read a report's updates, up to this one. */
    suspend fun readFeedbackUpdates(askId: String, feedbackId: String, updateId: String) {
        post("help", "ask", askId, "feedback", feedbackId, "updates", updateId, "read")
    }

    // Did this answer it? and Still stuck.

    suspend fun vote(askId: String, index: Int, helpful: Boolean) {
        post("help", "feedback", body = buildJsonObject {
            put("kind", "answer")
            put("id", AssistantLogic.answerId(askId, index))
            put("helpful", helpful)
        })
    }

    suspend fun stuck(askId: String): AssistantStuck = decode(get("help", "ask", askId, "stuck"), AssistantStuck.serializer())

    /** Counts that the person chose to tell it what is still wrong. */
    suspend fun recordStuckRetry(askId: String) { post("help", "ask", askId, "stuck", body = buildJsonObject { put("choice", "retry") }) }

    /** The conversation as a task in an admin's own list; answers the admin's name. */
    suspend fun askAdmin(askId: String): AssistantSentToAdmin = decode(post("help", "ask", askId, "admin"), AssistantSentToAdmin.serializer())

    // Images are kept in the person's own account whichever one the app is in: a conversation is theirs, not the team's.

    suspend fun uploadImage(name: String, mime: String, bytes: ByteArray): String {
        val multipart = MultipartBody.Builder().setType(MultipartBody.FORM)
            .addFormDataPart("file", name, bytes.toRequestBody(mime.toMediaType())).build()
        val encoded = Buffer().apply { multipart.writeTo(this) }.readByteArray()
        val made = decode(api.request(handle, ApiRequest(listOf("attachments"), HttpMethod.POST, body = encoded,
            contentType = multipart.contentType().toString(), account = RequestAccount.Person)).requireSuccess(), JsonObject.serializer())
        return (made["id"] as? JsonPrimitive)?.takeIf { it.isString }?.content ?: throw ProtocolException()
    }

    suspend fun image(id: String): ByteArray = api.request(handle, ApiRequest(listOf("attachments", id),
        maxResponseBytes = 25L * 1024 * 1024, account = RequestAccount.Person)).requireSuccess().body

    private suspend fun get(vararg path: String): ApiResponse = api.request(handle, ApiRequest(path.toList())).requireSuccess()

    private suspend fun post(vararg path: String, body: JsonObject? = null): ApiResponse =
        api.request(handle, ApiRequest(path.toList(), HttpMethod.POST, body = body?.toString()?.encodeToByteArray())).requireSuccess()

    private fun conversation(response: ApiResponse) = decode(response, AssistantConversation.serializer())
    private fun <T> decode(response: ApiResponse, serializer: DeserializationStrategy<T>): T = Wire.decode(response.body, serializer)

    private fun kotlinx.serialization.json.JsonObjectBuilder.attachments(ids: List<String>) {
        if (ids.isNotEmpty()) putJsonArray("attachmentIds") { ids.forEach { add(it) } }
    }
}
