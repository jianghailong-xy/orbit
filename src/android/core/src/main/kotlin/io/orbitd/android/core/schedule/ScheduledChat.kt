package io.orbitd.android.core.schedule

import io.orbitd.android.core.auth.OrbitApi
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.net.ApiRequest
import io.orbitd.android.core.net.HttpMethod
import io.orbitd.android.core.protocol.Wire
import kotlinx.serialization.Serializable
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonObject

// The Scheduled page's chat (docs/scheduled-chat-design.md §3, §4, §6; src/shared/src/schedule.ts `SchedulePageChat*`), the twin of OrbitKit's
// ScheduledChat.swift and ScheduledChatLogic.swift: `GET /schedules/chat` reads the account's open page chat and Orbit's opening for a new
// one, `POST /schedules/chat` opens one with the person's first words, and each later message carries the page's view as `context`.
// Every field an older server may leave out decodes to its empty value.

/** Orbit's opening (§4.1): the counts and the next run, the examples, and what applies at once. Drawn by the server. */
@Serializable
data class SchedulePageChatOpening(
    /** "You have 4 scheduled tasks: 2 active, 2 paused, none failing." */
    val summary: String = "",
    /** "Next: Nightly dependency audit, tomorrow at 06:00 on dev-box.", or null when nothing is due. */
    val nextText: String? = null,
    val examplesLead: String = "",
    val examples: List<String> = emptyList(),
    val closing: String = "",
)

/** `GET /schedules/chat`: the account's open page chat, if any, and the opening a new one starts with. */
@Serializable
data class SchedulePageChatResponse(val sessionId: String? = null, val opening: SchedulePageChatOpening = SchedulePageChatOpening())

/** The chat the words went to, and whether this request made it (`created: false`: said in the open one). */
@Serializable
data class SchedulePageChatOpenAnswer(val sessionId: String, val created: Boolean = false)

/** What a page chat's message carries of the page (§2.4, §4.2): the workspace the list is filtered to and the schedule whose chip is on. */
data class SchedulePageChatContext(val scheduleFilter: String? = null, val scheduleId: String? = null)

/** One Scheduled chat as the history and the button read it (OrbitKit `ScheduledChatLogic.row`). */
data class ScheduledChatRow(val sessionId: String, val title: String, val open: Boolean, val completed: Boolean, val working: Boolean,
    val needsYou: Int, val lastActiveAt: String)

/** The words of the Scheduled chat, as the web says them (web lib/scheduledChat.ts, components/ScheduleChatExtras.tsx). */
object ScheduledChatCopy {
    const val BUTTON = "Agent"
    const val TITLE = "Scheduled chat"
    const val RUNS_IN = "Runs in"
    const val OPEN_SESSION = "Open as a session"
    const val HISTORY = "Scheduled chats"
    const val NO_HISTORY = "No Scheduled chats yet"
    const val PLACEHOLDER = "Ask about your schedules, or say what to change…"
    const val NO_WORKSPACE = "Add a machine or Orbit Cloud to manage your schedules by chat"
    const val CHOOSE_WORKSPACE = "Choose where this chat runs"
    /** The session row's tag (`SCHEDULE_PAGE_CHAT_COPY.fromScheduled`). */
    const val FROM_SCHEDULED = "From Scheduled"
    const val RUN_NOW = "Run now"
    const val STARTED = "Started"
    const val OPEN_RUN = "open run"
    /** The schedule's sheet opened from the chat goes back to the conversation by this. */
    const val BACK = "Chat"
    const val FAB_WORKING = "Working…"
    fun waiting(n: Int): String = "$n waiting"

    /** The web's exported strings by name, for the parity test. */
    val web: Map<String, String> = mapOf("SCHEDULED_CHAT_BUTTON" to BUTTON, "SCHEDULED_CHAT_TITLE" to TITLE, "SCHEDULED_CHAT_HISTORY" to HISTORY,
        "SCHEDULED_CHAT_NO_HISTORY" to NO_HISTORY, "SCHEDULED_CHAT_PLACEHOLDER" to PLACEHOLDER, "SCHEDULED_CHAT_NO_WORKSPACE" to NO_WORKSPACE,
        "SCHEDULED_CHAT_CHOOSE_WORKSPACE" to CHOOSE_WORKSPACE)
    /** `RUN_NOW_COPY`, by key. */
    val runNowWeb: Map<String, String> = mapOf("button" to RUN_NOW, "started" to STARTED, "openRun" to OPEN_RUN)
}

/** A Run now button an answer offered: once per schedule per message. */
data class RunNowOffer(val scheduleId: String, val messageKey: String)

/** The Run now card an answer draws: the offer and the schedule's title as the server's list has it. */
data class RunNowCard(val scheduleId: String, val title: String)

/** The Scheduled chat's rules (OrbitKit `ScheduledChatLogic`; web lib/scheduledChat.ts, scheduledChatOffers.ts). */
object ScheduledChatLogic {
    /** A session opened by the page chat's door (`chatOrigin`). */
    const val ORIGIN = "SCHEDULE_CHAT"
    /** The offer's link scheme, which the transcript leaves inert: the card under the answer is the press. */
    const val RUN_NOW_SCHEME = "orbit-run-now"

    fun isScheduledChat(chatOrigin: String?): Boolean = chatOrigin == ORIGIN

    /** The tag a session's row carries: From Scheduled for a page chat, none otherwise. */
    fun originTag(chatOrigin: String?): String? = if (isScheduledChat(chatOrigin)) ScheduledChatCopy.FROM_SCHEDULED else null

    /** Which chat the button opens: the one with a card waiting, else the account's open one (`GET`'s), else the newest open one, else a new chat (null). */
    fun toOpen(chats: List<ScheduledChatRow>, openId: String?): String? {
        val rows = chats.filter { it.open && !it.completed }
        return rows.firstOrNull { it.needsYou > 0 }?.sessionId ?: openId ?: rows.firstOrNull()?.sessionId
    }

    /** Where Runs in starts: the page's workspace filter when one is set, else the first of the owner's workspaces — never the last one used. */
    fun <T> defaultWorkspace(filter: String?, choices: List<T>, idOf: (T) -> String, same: (String, String) -> Boolean): T? =
        filter?.let { f -> choices.firstOrNull { same(idOf(it), f) } } ?: choices.firstOrNull()

    /** What a message carries of the page: nothing when it carries neither. */
    fun context(filter: String?, selected: String?): SchedulePageChatContext? =
        if (filter == null && selected == null) null else SchedulePageChatContext(filter, selected)

    /** `{ context }` for a later message's turn. */
    fun turnContext(context: SchedulePageChatContext?): JsonObject? = context?.let {
        buildJsonObject {
            putJsonObject("context") {
                it.scheduleFilter?.let { f -> put("scheduleFilter", f) }
                it.scheduleId?.let { s -> put("scheduleId", s) }
            }
        }
    }

    /** `POST /schedules/chat {text, workspaceId}`. */
    fun createBody(text: String, workspaceId: String?): JsonObject = buildJsonObject {
        put("text", text)
        workspaceId?.takeIf { it.isNotEmpty() }?.let { put("workspaceId", it) }
    }

    // MARK: Run now (§4.6)

    private val marker = Regex("""${RUN_NOW_SCHEME}:([A-Za-z0-9_-]+)""")

    /** Each schedule an answer offered to run (`[Run now](orbit-run-now:<id>)`), once per answer, in the order said. */
    fun offeredIds(text: String): List<String> = marker.findAll(text).map { it.groupValues[1] }.distinct().toList()

    /**
     * The cards an answer draws: in a Scheduled page chat alone ([chatOrigin]), one per offered id that names a listed schedule that has
     * not ended, titled by the list. An id the list does not hold, or a schedule that ended, draws nothing.
     */
    fun runNowCards(text: String, chatOrigin: String?, schedules: List<ScheduleView>, same: (String, String) -> Boolean): List<RunNowCard> {
        if (!isScheduledChat(chatOrigin)) return emptyList()
        return offeredIds(text).mapNotNull { id ->
            val schedule = schedules.firstOrNull { same(it.id, id) } ?: return@mapNotNull null
            if (schedule.state == "ENDED") null else RunNowCard(id, schedule.title)
        }
    }

    private val link = Regex("""\[[^\]\n]*]\($RUN_NOW_SCHEME:([A-Za-z0-9_-]+)\)""")

    /** The answer's words with each Run now link taken out whose card is drawn, so the offer reads once; a link no card stands for stays, inert. */
    fun withoutDrawnOffers(text: String, drawn: List<String>, same: (String, String) -> Boolean): String {
        if (drawn.isEmpty() || !text.contains("$RUN_NOW_SCHEME:")) return text
        val out = link.replace(text) { m -> if (drawn.any { same(it, m.groupValues[1]) }) "" else m.value }
        val kept = ArrayList<String>()
        for (line in out.split("\n")) {
            val blank = line.isBlank()
            if (blank && kept.lastOrNull()?.isBlank() == true) continue
            kept.add(if (blank) "" else line)
        }
        return kept.joinToString("\n").trim()
    }
}

/** The Scheduled chat's two doors. */
class ScheduledChatApi(private val api: OrbitApi, private val handle: SessionHandle) {
    suspend fun read(timezone: String): SchedulePageChatResponse = Wire.decode(
        api.request(handle, ApiRequest(listOf("schedules", "chat"), query = listOf("timezone" to timezone))).requireSuccess().body,
        SchedulePageChatResponse.serializer())

    suspend fun open(text: String, workspaceId: String): SchedulePageChatOpenAnswer = Wire.decode(
        api.request(handle, ApiRequest(listOf("schedules", "chat"), HttpMethod.POST,
            body = ScheduledChatLogic.createBody(text, workspaceId).toString().encodeToByteArray())).requireSuccess().body,
        SchedulePageChatOpenAnswer.serializer())
}
