package io.orbitd.android.core.assistant

import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.KSerializer
import kotlinx.serialization.Serializable
import kotlinx.serialization.builtins.ListSerializer
import kotlinx.serialization.descriptors.SerialDescriptor
import kotlinx.serialization.encoding.Decoder
import kotlinx.serialization.encoding.Encoder
import kotlinx.serialization.json.JsonArray
import kotlinx.serialization.json.JsonDecoder
import kotlinx.serialization.json.JsonElement
import kotlinx.serialization.json.JsonNull
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive

// The Orbit Assistant's wire shapes (src/shared/src/help.ts, `HelpAsk…` and `Guide…`). States and kinds are Strings, and a list
// leaves out a row this build cannot read, so what a newer server adds costs that one row and never the conversation.

/** A list read row by row: one that does not decode becomes [unreadable] (left out where that is null). */
internal abstract class RowsSerializer<T : Any>(private val row: KSerializer<T>, private val unreadable: T? = null) : KSerializer<List<T>> {
    private val list = ListSerializer(row)
    override val descriptor: SerialDescriptor = list.descriptor
    override fun serialize(encoder: Encoder, value: List<T>) = list.serialize(encoder, value)
    override fun deserialize(decoder: Decoder): List<T> {
        val rows = (decoder as JsonDecoder).decodeJsonElement() as? JsonArray ?: return emptyList()
        return rows.mapNotNull { element -> runCatching { decoder.json.decodeFromJsonElement(row, element) }.getOrNull() ?: unreadable }
    }
}

/** The page a question was asked from, as the server keeps it. */
@Serializable
data class AssistantPage(val route: String = "", val label: String = "")

/** What a conversation started from a failure card is about; [failureKind] null when the failure was not classified. */
@Serializable
data class AssistantFailure(val objectKind: String = "", val objectId: String? = null, val failureKind: String? = null)

/** One message, in the order said. An assistant message with [error] is a question that got no answer. */
@Serializable
data class AssistantMessage(
    /** `user` or `assistant`; "" for a row this build cannot read, which keeps its place (an answer's vote names it by place). */
    val role: String = "",
    val text: String = "",
    val at: String = "",
    val error: String? = null,
    val attachmentIds: List<String> = emptyList(),
    /** Read by [AssistantCard.of]. */
    val card: JsonElement? = null,
)

/** `GET /help/ask/:id`. */
@Serializable
data class AssistantConversation(
    val id: String,
    /** The first question. */
    val title: String = "",
    val page: AssistantPage? = null,
    val failure: AssistantFailure? = null,
    /** `working`, `answered` or `failed`. */
    val status: String = "answered",
    @Serializable(MessageRows::class) val messages: List<AssistantMessage> = emptyList(),
    /** While working: the answer's Markdown as far as it is written. */
    val draft: String? = null,
    @Serializable(CheckRows::class) val checks: List<AssistantCheck> = emptyList(),
    @Serializable(ActionRows::class) val actions: List<AssistantAction> = emptyList(),
    @Serializable(FeedbackRows::class) val feedback: List<AssistantFeedback> = emptyList(),
    /** The replies to a report it drafted, oldest first. */
    @Serializable(ReplyRows::class) val replies: List<AssistantReply> = emptyList(),
) {
    val working: Boolean get() = status == "working"
    val collecting: Boolean get() = checks.any { it.state == "collecting" }
}

/** One row of the past conversations. */
@Serializable
data class AssistantRow(
    val id: String,
    val title: String = "",
    /** What the page it was asked from is called. */
    val origin: String? = null,
    /** `working`, `answered`, `failed` or `with-admin`. */
    val outcome: String = "answered",
    val createdAt: String = "",
    /** The admin it was sent to (Still stuck → Ask your admin). */
    val sentTo: String? = null,
)

/** `GET /help/ask/conversations`. */
@Serializable
data class AssistantList(@Serializable(ConversationRows::class) val questions: List<AssistantRow> = emptyList())

// ── Still stuck ─────────────────────────────────────────────────────────────────────────────────────────────────────

@Serializable
data class AssistantAdmin(val name: String)

@Serializable
data class AssistantSentToAdmin(val adminName: String, val at: String = "")

/** `GET /help/ask/:id/stuck`: [admin] is null for an admin, and where there is nobody else to ask. */
@Serializable
data class AssistantStuck(val admin: AssistantAdmin? = null, val sentToAdmin: AssistantSentToAdmin? = null)

// ── Machine checks ──────────────────────────────────────────────────────────────────────────────────────────────────

/** One check the assistant offers to collect: its name, which engine or workspace it is of, and the server's words for it. */
@Serializable
data class AssistantCheckItem(
    val name: String,
    val engine: String? = null,
    val workspaceId: String? = null,
    val label: String = name,
    val note: String = "",
    /** Ticked when the offer opens. */
    val selected: Boolean = false,
) {
    val key: String get() = "$name:${engine.orEmpty()}:${workspaceId.orEmpty()}"
}

/** The checks offered on one machine. Nothing is collected until the person presses Collect. */
@Serializable
data class AssistantCheckOffer(
    val machineId: String,
    val machine: String,
    @Serializable(CheckItemRows::class) val items: List<AssistantCheckItem> = emptyList(),
    /** `offline` or `outdated`: why the machine cannot collect now. */
    val unavailable: String? = null,
)

/** One collected check, as the person reads it before sending. */
@Serializable
data class AssistantCheckResult(
    val name: String,
    val engine: String? = null,
    val workspaceId: String? = null,
    val label: String = name,
    /** Why the machine did not run it. */
    val refused: String? = null,
    /** `runner-log`: the newest log lines, oldest first. */
    val lines: List<String> = emptyList(),
    /** The rest: words, numbers and flags. */
    val facts: JsonObject? = null,
) {
    val key: String get() = "$name:${engine.orEmpty()}:${workspaceId.orEmpty()}"
}

/** One collection: `collecting`, `collected` (nothing sent yet), `sent` or `discarded`. */
@Serializable
data class AssistantCheck(
    val id: String,
    val machineId: String = "",
    val machine: String = "",
    val state: String,
    val askedAt: String = "",
    val collectedAt: String? = null,
    @Serializable(CheckResultRows::class) val results: List<AssistantCheckResult> = emptyList(),
)

// ── Changes the assistant proposes ──────────────────────────────────────────────────────────────────────────────────

@Serializable
data class AssistantSetting(val key: String, val title: String = key, val from: JsonElement = JsonNull, val to: JsonElement = JsonNull)

@Serializable
data class AssistantResend(val sessionId: String, val sessionTitle: String = "", val text: String = "")

/** A change that waits for, or had, the person's decision: `pending`, `approved`, `dismissed` or `stale`. */
@Serializable
data class AssistantAction(
    val id: String,
    val kind: String = "",
    val state: String,
    /** The server's title. */
    val title: String = "",
    /** The assistant's reason. */
    val reason: String = "",
    val setting: AssistantSetting? = null,
    val resend: AssistantResend? = null,
    val decidedAt: String? = null,
) {
    /** Whether this build can say what Apply would do. A change it cannot show is never offered for a press. */
    val shown: Boolean get() = setting != null || resend != null
}

// ── Send feedback ───────────────────────────────────────────────────────────────────────────────────────────────────

/** One entry of a report's discussion: what an admin, or their agent, told its sender (words, a change of status, or both), or a reply of the sender's. */
@Serializable
data class AssistantFeedbackUpdate(
    val id: String,
    val note: String? = null,
    val status: String? = null,
    /** The person who sent the report wrote it. */
    val sender: Boolean = false,
    val by: String? = null,
    val agent: Boolean = false,
    val at: String = "",
    /** Whether the other side has read it: the sender, or for the sender's own reply an admin. */
    val read: Boolean = true,
) {
    /** Whether it is news to the sender. Their own reply never is: its [read] is the admins'. */
    val unread: Boolean get() = !sender && !read
}

/** One Send feedback card: the draft while `offered`, and the words as they went once `sent`. */
@Serializable
data class AssistantFeedback(
    val id: String,
    val state: String,
    /** `bug` or `request`. */
    val feedback: String = "bug",
    val title: String = "",
    val report: String = "",
    val attachmentIds: List<String> = emptyList(),
    /** Whether this Orbit has an admin who can read it. */
    val receivable: Boolean = false,
    val sentAt: String? = null,
    /** `new`, `planned`, `resolved` or `declined`; null while offered. */
    val status: String? = null,
    @Serializable(FeedbackUpdateRows::class) val updates: List<AssistantFeedbackUpdate> = emptyList(),
)

/** One report of the person's, as a drafted reply names it. */
@Serializable
data class AssistantReplyReport(
    /** The conversation its card is in. */
    val askId: String,
    val feedbackId: String,
    val title: String = "",
    val status: String = "new",
)

/** A reply to a report that the assistant drafted: `offered` until the person sends it, then `sent`. */
@Serializable
data class AssistantReply(
    val id: String,
    val state: String,
    /** The draft, or the words as they were sent. */
    val note: String = "",
    /** The report it goes to; null while the person has to pick one of [choices]. */
    val report: AssistantReplyReport? = null,
    @Serializable(ReplyReportRows::class) val choices: List<AssistantReplyReport> = emptyList(),
    val sentAt: String? = null,
)

internal object MessageRows : RowsSerializer<AssistantMessage>(AssistantMessage.serializer(), unreadable = AssistantMessage())
internal object CheckRows : RowsSerializer<AssistantCheck>(AssistantCheck.serializer())
internal object ActionRows : RowsSerializer<AssistantAction>(AssistantAction.serializer())
internal object FeedbackRows : RowsSerializer<AssistantFeedback>(AssistantFeedback.serializer())
internal object ConversationRows : RowsSerializer<AssistantRow>(AssistantRow.serializer())
internal object CheckItemRows : RowsSerializer<AssistantCheckItem>(AssistantCheckItem.serializer())
internal object CheckResultRows : RowsSerializer<AssistantCheckResult>(AssistantCheckResult.serializer())
internal object ReplyRows : RowsSerializer<AssistantReply>(AssistantReply.serializer())
internal object ReplyReportRows : RowsSerializer<AssistantReplyReport>(AssistantReplyReport.serializer())
internal object FeedbackUpdateRows : RowsSerializer<AssistantFeedbackUpdate>(AssistantFeedbackUpdate.serializer())

// ── The one card an answer may carry ────────────────────────────────────────────────────────────────────────────────

sealed interface AssistantCard {
    @Serializable
    data class CheckMachine(val offer: AssistantCheckOffer) : AssistantCard
    @Serializable
    data class CopyCommand(val title: String = "", val command: String, val note: String = "") : AssistantCard
    /** Where it stands is read from [AssistantConversation.feedback], by this id. */
    @Serializable
    data class SendFeedback(val feedbackId: String) : AssistantCard
    /** A reply to a report: where it stands is read from [AssistantConversation.replies], by this id. */
    @Serializable
    data class ReplyFeedback(val replyId: String) : AssistantCard
    /** `change-setting` or `resend-message`: its words and its state are read from [AssistantConversation.actions], by this id. */
    @Serializable
    data class Change(val actionId: String) : AssistantCard
    /** A kind a newer server added, or a card this build cannot read: the answer stands without it. */
    data object Unknown : AssistantCard

    companion object {
        fun of(card: JsonElement?): AssistantCard? {
            if (card == null || card is JsonNull) return null
            val serializer = when (((card as? JsonObject)?.get("kind") as? JsonPrimitive)?.content) {
                "check-machine" -> CheckMachine.serializer()
                "copy-command" -> CopyCommand.serializer()
                "send-feedback" -> SendFeedback.serializer()
                "reply-feedback" -> ReplyFeedback.serializer()
                "change-setting", "resend-message" -> Change.serializer()
                else -> return Unknown
            }
            return runCatching { Wire.json.decodeFromJsonElement(serializer, card) }.getOrDefault(Unknown)
        }
    }
}
