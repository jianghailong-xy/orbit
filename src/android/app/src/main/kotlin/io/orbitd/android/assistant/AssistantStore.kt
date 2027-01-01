package io.orbitd.android.assistant

import androidx.compose.runtime.getValue
import androidx.compose.runtime.mutableIntStateOf
import androidx.compose.runtime.mutableStateListOf
import androidx.compose.runtime.mutableStateMapOf
import androidx.compose.runtime.mutableStateOf
import androidx.compose.runtime.setValue
import androidx.compose.runtime.snapshotFlow
import io.orbitd.android.OrbitApplication
import io.orbitd.android.core.assistant.AssistantAction
import io.orbitd.android.core.assistant.AssistantApi
import io.orbitd.android.core.assistant.AssistantCheckItem
import io.orbitd.android.core.assistant.AssistantCheckOffer
import io.orbitd.android.core.assistant.AssistantConversation
import io.orbitd.android.core.assistant.AssistantFeedback
import io.orbitd.android.core.assistant.AssistantLogic
import io.orbitd.android.core.assistant.AssistantReply
import io.orbitd.android.core.assistant.AssistantReplyReport
import io.orbitd.android.core.assistant.AssistantRow
import io.orbitd.android.core.assistant.AssistantSetting
import io.orbitd.android.core.assistant.AssistantStuck
import io.orbitd.android.core.auth.SessionHandle
import io.orbitd.android.core.guests.GuestImages
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.net.ApiError
import java.util.UUID
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Dispatchers
import kotlinx.coroutines.delay
import kotlinx.coroutines.flow.first
import kotlinx.coroutines.launch
import kotlinx.coroutines.withContext

/** An image staged in the assistant's composer: uploaded as it is attached, [remoteId] once the server has it. */
class AssistantImage(val id: String, val name: String, val mime: String, val bytes: ByteArray, val remoteId: String? = null)

/** What is typed and staged for one conversation, or for the new one. */
data class AssistantDraft(val text: String = "", val images: List<AssistantImage> = emptyList(), val sending: Boolean = false, val error: String? = null) {
    val uploading: Boolean get() = images.any { it.remoteId == null }
}

/** What the person changed on a Send feedback card they have not sent. */
data class ReportEdit(val kind: String, val title: String, val report: String, val includePage: Boolean = true,
    val leftOut: Set<String> = emptySet(), val editing: Boolean = false, val closed: Boolean = false,
    /** An earlier draft the person opened again. */
    val opened: Boolean = false) {
    val empty: Boolean get() = title.isBlank() || report.isBlank()
}

/** What the person did to a drafted reply they have not sent; [picked] is the report, where the assistant could not tell. */
data class ReplyEdit(val note: String, val picked: AssistantReplyReport? = null, val editing: Boolean = false, val closed: Boolean = false, val opened: Boolean = false)

/**
 * The Orbit Assistant of one signed-in account (web lib/guide.tsx and GuidePanel.tsx), kept for the process so what is typed, staged or
 * edited is still there after the sheet closes or the screen turns: whether this server has it, whether the sheet is up and on what,
 * the conversations read, and each press whose answer is still out. Nothing here changes anything on its own: every change is a call of
 * [approve], which only the card's button makes.
 */
class AssistantStore private constructor(private val app: OrbitApplication, val handle: SessionHandle, private val scope: CoroutineScope) {
    private val api = AssistantApi(app.session, handle)
    private val l10n: OrbitL10n get() = app.l10nStore.l10n

    /** Whether this server has an assistant: false until it says so, and the drawer shows no ✦. */
    var available by mutableStateOf(false)
        private set
    private var asked = false
    var shown by mutableStateOf(false)
        private set
    /** The past conversations are up, in a card over the open one. */
    var history by mutableStateOf(false)
    /** The conversation in the sheet; null for a new one. */
    var askId by mutableStateOf<String?>(null)
        private set

    /** Still stuck → "Tell it what's still wrong" was pressed: the composer takes the cursor and sets it back to 0. */
    var focusAsked by mutableIntStateOf(0)

    val conversations = mutableStateMapOf<String, AssistantConversation>()
    /** Why a conversation, or [PAST], could not be read. */
    val readErrors = mutableStateMapOf<String, String>()
    var past by mutableStateOf<List<AssistantRow>?>(null)
        private set
    private val drafts = mutableStateMapOf<String, AssistantDraft>()
    /** The new conversation's draft: another one once New conversation is pressed while its first question is on its way. */
    private var newKey by mutableStateOf(NEW)
    private var newCount = 0

    /** Presses whose answer is still out, and the last refusal, by the card they are of. */
    val pressing = mutableStateMapOf<String, Boolean>()
    val failures = mutableStateMapOf<String, String>()
    /** The applied changes undone here, and the check offers put away. */
    val undone = mutableStateListOf<String>()
    val closedOffers = mutableStateListOf<String>()
    val votes = mutableStateMapOf<String, Boolean>()
    val stuck = mutableStateMapOf<String, AssistantStuck>()
    private val reports = mutableStateMapOf<String, ReportEdit>()
    private val replyEdits = mutableStateMapOf<String, ReplyEdit>()
    /** What the person has written on a report they sent and not sent yet, by report. */
    private val replies = mutableStateMapOf<String, String>()
    /** The report "Open the discussion" was pressed for, until its card has been scrolled to. */
    var wantedReport by mutableStateOf<String?>(null)
    /** The report whose reply box has the cursor. */
    var answering by mutableStateOf<String?>(null)
    private val images = object : LinkedHashMap<String, ByteArray>(16, 0.75f, true) {
        override fun removeEldestEntry(eldest: MutableMap.MutableEntry<String, ByteArray>) = size > 12
    }

    /** Counts what was written into each of [conversations]: a read that left before the last one is dropped. */
    private val written = mutableMapOf<String, Int>()

    /** `GET /auth/capabilities`, until it has answered once. */
    fun loadCapability() {
        if (asked) return
        asked = true
        scope.launch {
            try { available = api.enabled() }
            catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { asked = false }
        }
    }

    fun open() { history = false; shown = true }
    fun close() { shown = false }
    /** Leaves the past conversations, else the sheet. */
    fun back() { if (history) history = false else close() }
    fun show(id: String) { askId = id; history = false }
    fun newConversation() {
        if (draft(newKey).sending) newKey = "new:${++newCount}"
        askId = null; history = false
    }

    // Drafts: the new conversation's under [newKey], each other one's under its id.

    fun draft(key: String = askId ?: newKey): AssistantDraft = drafts[key] ?: AssistantDraft()
    private fun edit(key: String, change: (AssistantDraft) -> AssistantDraft) { drafts[key] = change(draft(key)) }
    fun type(text: String) = edit(askId ?: newKey) { it.copy(text = text.take(AssistantLogic.QUESTION_CHARS), error = null) }
    fun refuse(message: String) = edit(askId ?: newKey) { it.copy(error = message) }

    fun attach(name: String, mime: String, bytes: ByteArray) {
        val key = askId ?: newKey
        val refusal = when {
            draft(key).images.size >= AssistantLogic.IMAGES -> l10n.t(Common.helpAskTooManyImages, mapOf("count" to AssistantLogic.IMAGES))
            mime !in GuestImages.TYPES -> l10n.t(Sessions.composerImagesOnly)
            bytes.isEmpty() -> l10n.t(Sessions.attachmentImportEmpty)
            bytes.size > GuestImages.MAX_BYTES -> l10n.t(Sessions.composerAttachImageTooLarge)
            else -> null
        }
        if (refusal != null) return edit(key) { it.copy(error = refusal) }
        val image = AssistantImage(UUID.randomUUID().toString(), name, mime, bytes)
        edit(key) { it.copy(images = it.images + image, error = null) }
        scope.launch {
            try {
                val remote = api.uploadImage(name, mime, bytes)
                images[remote] = bytes
                edit(key) { d -> d.copy(images = d.images.map { if (it.id == image.id) AssistantImage(it.id, name, mime, bytes, remote) else it }) }
            } catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) {
                // One that did not go up is not staged: the message says why.
                if (draft(key).images.any { it.id == image.id })
                    edit(key) { d -> d.copy(images = d.images.filterNot { it.id == image.id }, error = words(failure, l10n.t(Sessions.attachmentImportUnreadable))) }
            }
        }
    }

    fun detach(id: String) = edit(askId ?: newKey) { d -> d.copy(images = d.images.filterNot { it.id == id }) }

    /** Whether Send would go: words, every image up, and no answer being written. */
    fun canSend(): Boolean {
        val id = askId
        val draft = draft()
        return draft.text.isNotBlank() && !draft.sending && !draft.uploading && (id == null || conversations[id]?.working == false)
    }

    /** Sends the draft: the first question of a new conversation, or a follow-up. */
    fun send() { if (canSend()) send(draft().text, draft().images) }

    /** A suggested question, asked as it stands; what is typed stays typed. */
    fun suggest(question: String) { if (askId == null && !draft(newKey).sending) send(question, emptyList()) }

    private fun send(text: String, sent: List<AssistantImage>) {
        val id = askId
        val key = id ?: newKey
        val attachments = sent.mapNotNull { it.remoteId }
        val composed = text == draft(key).text
        edit(key) { it.copy(sending = true, error = null) }
        scope.launch {
            try {
                if (id == null) {
                    val made = api.ask(text.trim(), attachments)
                    // The person may have started another, or opened a past one, while it was on its way.
                    if (askId == null && newKey == key) askId = made
                } else keep(api.followUp(id, text.trim(), attachments))
                // What was typed or staged while it was sent stays.
                edit(key) { d -> d.copy(text = if (composed && d.text == text) "" else d.text, images = d.images.filterNot { image -> sent.any { it.id == image.id } }, sending = false) }
                loadPast()
            } catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) {
                // Its words come back to the new conversation, unless something is written there by now.
                if (id == null && draft(newKey) == AssistantDraft()) newKey = key
                edit(key) { it.copy(sending = false, error = words(failure, l10n.t(if (id == null) Common.helpAskSendError else Common.helpAskFollowUpError))) }
            }
        }
    }

    // Reading

    private fun keep(read: AssistantConversation) { written.merge(read.id, 1, Int::plus); conversations[read.id] = read; readErrors.remove(read.id) }

    /** Reads a conversation; false when it could not be. */
    private suspend fun read(id: String): Boolean {
        val before = written[id]
        return try {
            val read = api.conversation(id)
            if (written[id] == before) keep(read)
            true
        } catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { readErrors[id] = words(failure, l10n.t(Common.helpAskReadError)); false }
    }

    /** Keeps the conversation in the sheet read: its answer as it is written, a collection until the machine has answered. */
    suspend fun follow(id: String) {
        while (true) {
            val read = read(id)
            val now = conversations[id]
            when {
                !read -> pause(RETRY_MS)
                now?.working == true -> pause(AssistantLogic.DRAFT_POLL_MS)
                now?.collecting == true -> pause(AssistantLogic.POLL_MS)
                else -> { snapshotFlow { conversations[id]?.let { it.working || it.collecting } }.first { it == true }; pause(AssistantLogic.DRAFT_POLL_MS) }
            }
        }
    }

    /** Keeps the past conversations read while their card is up, until none is still being answered. */
    suspend fun followPast() {
        while (true) {
            readPast()
            if (past?.none { it.outcome == "working" } == true) return
            pause(RETRY_MS)
        }
    }

    private fun loadPast() { scope.launch { readPast() } }
    private suspend fun readPast() {
        try { past = api.conversations(); readErrors.remove(PAST) }
        catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { readErrors[PAST] = words(failure, l10n.t(Common.helpAskReadError)) }
    }

    /** Off the frame clock, as the page chats wait. */
    private suspend fun pause(ms: Long) = withContext(Dispatchers.Default) { delay(ms) }

    // The cards' buttons. Each press goes once while it is out, and a refusal is said on its card.

    private fun press(card: String, failed: String, id: String, act: suspend () -> Unit) {
        if (pressing[card] == true) return
        pressing[card] = true; failures.remove(card)
        scope.launch {
            try { act() }
            catch (cancel: CancellationException) { throw cancel }
            catch (failure: Exception) {
                failures[card] = words(failure, failed)
                // A card decided elsewhere, or gone stale, reads so once the conversation is read again.
                read(id)
            } finally { pressing.remove(card) }
        }
    }

    /** Apply, or Re-send: the person's own press. */
    fun approve(id: String, action: AssistantAction) = press(action.id, l10n.t(Common.guideApproveError), id) { keep(api.approve(id, action.id)) }
    fun dismiss(id: String, action: AssistantAction) = press(action.id, l10n.t(Common.guideDismissError), id) { keep(api.dismiss(id, action.id)) }
    fun undo(id: String, action: AssistantAction, setting: AssistantSetting) = press(action.id, l10n.t(Sessions.approvalSettingsSaveFailed), id) {
        api.saveSetting(setting.key, setting.from)
        undone += action.id
    }

    fun collect(id: String, offer: AssistantCheckOffer, items: List<AssistantCheckItem>) =
        press(offerKey(id, offer), l10n.t(Common.guideCollectError, mapOf("machine" to offer.machine)), id) {
            api.collectChecks(id, offer.machineId, items)
            read(id)
        }
    fun sendChecks(id: String, checkId: String) = press(checkId, l10n.t(Common.guideSendError), id) { keep(api.sendChecks(id, checkId)) }
    fun discardChecks(id: String, checkId: String) = press(checkId, l10n.t(Common.guideDiscardError), id) { api.discardChecks(id, checkId); read(id) }

    fun report(card: AssistantFeedback): ReportEdit = reports[card.id] ?: ReportEdit(card.feedback, card.title, card.report)
    fun editReport(card: AssistantFeedback, change: (ReportEdit) -> ReportEdit) { reports[card.id] = change(report(card)) }
    fun sendReport(id: String, card: AssistantFeedback, page: Boolean) = press(card.id, l10n.t(Common.feedbackSendError), id) {
        val edit = report(card)
        keep(api.sendFeedback(id, card.id, edit.kind, edit.title, edit.report, page && edit.includePage, card.attachmentIds.filterNot { it in edit.leftOut }))
        reports.remove(card.id)
    }

    fun replyText(card: AssistantFeedback): String = replies[card.id].orEmpty()
    fun writeReply(card: AssistantFeedback, text: String) { replies[card.id] = text.take(AssistantLogic.FEEDBACK_REPLY_CHARS) }
    /** Sends what the person wrote on a report; it stays written until the server has it. */
    fun reply(id: String, card: AssistantFeedback) {
        val text = replyText(card)
        if (text.isBlank()) return
        press(card.id, l10n.t(Common.feedbackReplyError), id) { keep(api.replyToFeedback(id, card.id, text)); replies.remove(card.id) }
    }

    fun replyEdit(card: AssistantReply): ReplyEdit = replyEdits[card.id] ?: ReplyEdit(card.note)
    fun editReply(card: AssistantReply, change: (ReplyEdit) -> ReplyEdit) { replyEdits[card.id] = change(replyEdit(card)) }
    /** Confirm and send on a drafted reply: the person's own press. */
    fun sendReply(id: String, card: AssistantReply, report: AssistantReplyReport) = press(card.id, l10n.t(Common.feedbackReplyError), id) {
        keep(api.sendReply(id, card.id, replyEdit(card).note, report.feedbackId))
        replyEdits.remove(card.id)
    }
    /** Brings a report's card into view, in the conversation it is in. */
    fun showReport(report: AssistantReplyReport) { wantedReport = report.feedbackId; show(report.askId) }

    /** The person has the report's updates in front of them. One that is not counted is counted the next time. */
    suspend fun readUpdates(id: String, card: AssistantFeedback) {
        val last = card.updates.lastOrNull { it.unread } ?: return
        try { api.readFeedbackUpdates(id, card.id, last.id); read(id) }
        catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { /* Still unread. */ }
    }

    /** Did this answer it? A vote that does not reach the server is not worth interrupting for. */
    fun vote(id: String, index: Int, helpful: Boolean) {
        votes[AssistantLogic.answerId(id, index)] = helpful
        quietly { api.vote(id, index, helpful) }
    }
    fun tellItAgain(id: String) = quietly { api.recordStuckRetry(id) }
    fun loadStuck(id: String) = quietly { stuck[id] = api.stuck(id) }
    fun askAdmin(id: String) = press("$STUCK$id", l10n.t(Common.helpStuckAdminError), id) {
        stuck[id] = (stuck[id] ?: AssistantStuck()).copy(sentToAdmin = api.askAdmin(id))
        loadPast()
    }
    private fun quietly(act: suspend () -> Unit) {
        scope.launch { try { act() } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { /* Not worth interrupting for. */ } }
    }

    suspend fun image(id: String): ByteArray = images[id] ?: api.image(id).also { images[id] = it }

    /** What a refusal says: the server's words where it gave some. */
    private fun words(failure: Throwable, fallback: String): String =
        (failure as? ApiError)?.messages?.firstOrNull()?.takeIf { it.isNotBlank() } ?: fallback

    companion object {
        private const val NEW = ""
        private const val RETRY_MS = 3_000L
        const val PAST = "past"
        const val STUCK = "stuck:"
        fun offerKey(id: String, offer: AssistantCheckOffer) = "offer:$id:${offer.machineId}"

        private val stores = mutableMapOf<SessionHandle, AssistantStore>()
        fun of(app: OrbitApplication, handle: SessionHandle): AssistantStore = synchronized(this) {
            stores.keys.filter { it !== handle }.forEach { stores.remove(it) }
            stores.getOrPut(handle) { AssistantStore(app, handle, app.processScope) }
        }
    }
}
