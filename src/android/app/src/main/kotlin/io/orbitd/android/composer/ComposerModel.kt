package io.orbitd.android.composer

import io.orbitd.android.core.auth.*
import io.orbitd.android.core.cards.ClaudeRegion
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.net.*
import io.orbitd.android.core.promptoptimizer.PromptOptimizationRequest
import io.orbitd.android.core.promptoptimizer.PromptOptimizer
import io.orbitd.android.core.promptoptimizer.PromptOptimizerState
import io.orbitd.android.core.promptoptimizer.optimizePrompt
import io.orbitd.android.core.protocol.Wire
import io.orbitd.android.core.teams.TeamAccounts
import io.orbitd.android.core.teams.WorkVisibility
import io.orbitd.android.directory.directoryError
import io.orbitd.android.management.RunnerPage
import io.orbitd.android.navigation.ObjectId
import io.orbitd.android.toast.OrbitToasts
import io.orbitd.android.toast.ToastTone
import kotlinx.coroutines.*
import kotlinx.coroutines.flow.*
import kotlinx.coroutines.sync.Mutex
import kotlinx.coroutines.sync.Semaphore
import kotlinx.coroutines.sync.withLock
import kotlinx.coroutines.sync.withPermit
import kotlinx.serialization.encodeToString
import kotlinx.serialization.json.*
import java.util.UUID

/** Lives with the login epoch, not an Activity. AuthSession owns all durable bytes and requests. */
class ComposerModel(val auth: AuthSession, val handle: SessionHandle, val sessionId: String,
    parent: CoroutineScope, val target: DraftTarget? = null,
    private val seedImage: suspend (remoteId: String, loadBytes: suspend () -> ByteArray?) -> Unit = { _, _ -> },
    private val onCatalogLoaded: (ComposerCatalog) -> Unit = {},
    private val onDraftChanged: (sessionId: String, text: String, attachmentMimeTypes: List<String>) -> Unit = { _, _, _ -> },
    private val refresh: () -> Unit = {}) {
    private val job = SupervisorJob(parent.coroutineContext[Job])
    private val scope = CoroutineScope(parent.coroutineContext + job)
    internal val api = ComposerApi(auth, handle, sessionId, target) { l10n }
    private val key = "composer-v1:${ObjectId.canonical(sessionId) ?: sessionId}"
    private val disk = Mutex()
    private val uploadSlots = Semaphore(2)
    private val uploads = mutableMapOf<String, Job>()
    private val mutable = MutableStateFlow(ComposerState())
    val state: StateFlow<ComposerState> = mutable.asStateFlow()
    /** The language the page draws in, for the words this model says itself: its toasts and notices. The composer sets it. */
    @Volatile var l10n: OrbitL10n = ENGLISH
    private val tray get() = PendingTrayWords(l10n)
    /** The page's chat this composer sends for, while the page shows it (ChatDoor). */
    @Volatile var door: ChatDoor? = null
    /** The newest seq of the conversation this composer sends into, as its page last read it: a message sent now is recognised by
     * its echo after it ([PendingSend.afterSeq]). Null until the page has read one. */
    @Volatile var seenSeq: Long? = null
    /** Whether this composer has started its own server catalog fetch (distinct from a synchronous warm seed). */
    @Volatile var catalogFetched: Boolean = false

    /** Seeds an already-known runner catalog synchronously so opening the model menu renders immediately without a spinner. */
    fun seedCatalog(catalog: ComposerCatalog) {
        mutable.update { if (it.catalog != null) it else it.copy(catalog = catalog, catalogError = null) }
    }

    init { restore() }
    fun restore() {
      if (state.value.loaded || state.value.busy) return
      mutable.update { it.copy(busy = true, error = null) }
      scope.launch {
        try {
            val bytes = auth.readData(handle, DataKind.DRAFT, key)
            val draft = bytes?.let { Wire.decode(it, ComposerDraft.serializer()) } ?: ComposerDraft()
            // A message the last run left in the outbox comes back as its Not sent bubble, with Retry and Put back: never sent again by
            // itself (owner decision 2, 2026-11-27). Update in place so a catalog or opening bubble adopted from a draft survives restore.
            mutable.update { it.copy(draft = draft, loaded = true, busy = false, error = null) }
            syncDraftPreview(draft)
            // An upload the last run left unfinished goes again from its saved copy: the chip spins, then lands or goes with why.
            draft.attachments.filter { it.remoteId == null }.forEach { retryUpload(it.id) }
        } catch (cancel: CancellationException) { throw cancel }
        catch (_: Exception) { mutable.value = ComposerState(error = l10n.t(Sessions.composerDraftNotRestored)) }
      }
    }

    fun close() { job.cancel() }
    private fun syncDraftPreview(draft: ComposerDraft = mutable.value.draft) {
        if (target == null) onDraftChanged(sessionId, draft.text, draft.attachments.map { it.mime })
    }
    private suspend fun persist() = disk.withLock {
        val draft = mutable.value.draft
        syncDraftPreview(draft)
        auth.writeData(handle, DataKind.DRAFT, key, Wire.json.encodeToString(draft).encodeToByteArray())
    }
    private fun error(e: Exception) {
        mutable.update { it.copy(error = if (e is ApiError) e.messages.firstOrNull() ?: directoryError(e, l10n)
            else if (e is IllegalStateException || e is IllegalArgumentException) e.message else directoryError(e, l10n)) }
        refresh()
    }
    private fun launch(block: suspend () -> Unit) = scope.launch {
        try { block() } catch (cancel: CancellationException) { throw cancel } catch (e: Exception) { error(e) }
    }
    /** [refs]: the chips' ids after a pick, a paste or a whole-chip delete ([ComposerRefs]); null keeps them. */
    fun edit(text: String, start: Int, end: Int, refs: Map<String, PickedReference>? = null) {
        if (!state.value.loaded) return
        mutable.update { it.copy(draft = it.draft.copy(text = text, selectionStart = start, selectionEnd = end, refs = refs ?: it.draft.refs)) }
        syncDraftPreview()
        launch { persist() }
    }
    fun clearError() { mutable.update { it.copy(error = null) } }

    // Prompt optimizer (docs/prompt-optimizer-design.md, board docs/mocks/prompt-optimizer), iOS ConsoleModel's. Every rule is
    // PromptOptimizerState's; this runs the request and puts text in the box.
    private var optimizeJob: Job? = null
    private fun optimizer(change: (PromptOptimizerState) -> PromptOptimizerState) = mutable.update { it.copy(optimizer = change(it.optimizer)) }

    /** ✦ Optimize pressed (frame 2): the draft goes to the server with this session — or, for a new session, the workspace picked (a
     * bare machine's has none yet). Pressed while busy (frame 3), it cancels. Nothing in the box changes until Use. */
    fun optimize() {
        if (state.value.optimizer.isOptimizing) { cancelOptimize(); return }
        val draft = state.value.draft.text
        val trimmed = draft.trim()
        if (trimmed.isEmpty()) return
        optimizer { it.start(draft) }
        val request = PromptOptimizationRequest(trimmed.take(PromptOptimizer.MAX_DRAFT_CHARS),
            sessionId = if (target == null) sessionId else null, workspaceId = target?.workspaceId?.takeIf { it.isNotEmpty() })
        optimizeJob?.cancel()
        optimizeJob = scope.launch {
            try {
                val result = auth.optimizePrompt(handle, request)
                optimizer { it.succeeded(result) }
            } catch (cancel: CancellationException) { throw cancel }
            catch (_: Exception) { optimizer { it.failedNow() } }
        }
    }

    /** The busy button pressed again: the press is dropped, the draft is as it was. */
    fun cancelOptimize() {
        optimizeJob?.cancel(); optimizeJob = null
        optimizer { it.cancel() }
    }

    /** Try again (frame 4's, or frame 6's failure line): the box's draft as it is now goes out again. */
    fun retryOptimize() { optimizer { it.dismiss() }; optimize() }

    /** × / back / swipe down: the sheet (or the failure line) goes; the draft is kept. */
    fun dismissOptimization() = optimizer { it.dismiss() }

    fun toggleOptimizationGloss() = optimizer { it.toggleGloss() }

    /** Use, or Edit, then use: the suggestion replaces the draft's words (attachments stay), the caret at its end. */
    fun useOptimization() {
        val text = state.value.optimizer.suggestion?.insertText ?: return
        val current = state.value.draft.text
        optimizer { it.use(current) }
        edit(text, text.length, text.length)
    }

    /** Frame 5's Undo: the owner's own draft comes back. */
    fun undoOptimization() {
        val o = state.value.optimizer
        val current = state.value.draft.text
        val draft = o.undoDraft?.takeIf { o.offersUndo(current) } ?: return
        optimizer { it.undo(current) }
        edit(draft, draft.length, draft.length)
    }

    /** The Undo toast went: Undo is no longer offered; a send of the unedited text still skips translation. */
    fun forgetOptimizationUndo() = optimizer { it.forgetUndo() }
    /** Why the box won't do what was asked of it, said as an error: there until dismissed. */
    fun refuse(message: String) { mutable.update { it.copy(error = message) } }
    suspend fun attachmentBytes(id: String): ByteArray = auth.readData(handle, DataKind.DRAFT, "$key:attachment:$id")
        ?.takeIf { it.isNotEmpty() } ?: error(l10n.t(Sessions.composerSavedCopyGone))

    /** The importer holds the URI grant until this durable copy succeeds. */
    fun importAttachment(attachment: StagedAttachment, read: suspend () -> Pair<StagedAttachment, ByteArray>, release: () -> Unit) {
        if (!state.value.loaded) { release(); return }
        mutable.update { it.copy(draft = it.draft.copy(attachments = it.draft.attachments + attachment),
            uploads = it.uploads + (attachment.id to 0f)) }
        val task = scope.launch(start = CoroutineStart.LAZY) {
            try {
                persist()
                uploadSlots.withPermit {
                    // A file that can't be read or isn't allowed (over the size limit) is refused with its reason alone, as iOS refuses one
                    // before staging it (`Attachments.rejectReason`): there was no upload to fail.
                    val (metadata, bytes) = try { read() } catch (cancel: CancellationException) { throw cancel }
                        catch (e: Exception) { uploadFailed(attachment, e, upload = false); return@withPermit }
                    auth.writeData(handle, DataKind.DRAFT, "$key:attachment:${attachment.id}", bytes)
                    if (state.value.draft.attachments.none { it.id == attachment.id }) return@withPermit
                    mutable.update { it.copy(draft = it.draft.copy(attachments = it.draft.attachments.map { a ->
                        if (a.id == attachment.id) metadata.copy(uri = null) else a })) }
                    persist()
                    uploadBytes(metadata, bytes)
                }
            } catch (cancel: CancellationException) { throw cancel }
            catch (e: Exception) { uploadFailed(attachment, e) }
            finally { release(); uploads.remove(attachment.id); mutable.update { it.copy(uploads = it.uploads - attachment.id) } }
        }
        uploads[attachment.id] = task; task.start()
    }
    private suspend fun uploadBytes(attachment: StagedAttachment, bytes: ByteArray) {
        val remote = api.upload(attachment, bytes) { percent ->
            mutable.update { if (it.draft.attachments.any { a -> a.id == attachment.id }) it.copy(uploads = it.uploads + (attachment.id to percent)) else it }
        }
        // Seed the shared transcript image cache from the uploaded bytes so sending/sent/queued/accepted/echoed bubbles render immediately.
        if (attachment.mime.startsWith("image/")) seedImage(remote) { bytes }
        // A removed chip must never be brought back by a delayed successful upload.
        mutable.update { it.copy(draft = it.draft.copy(attachments = it.draft.attachments.map { a ->
            if (a.id == attachment.id) a.copy(remoteId = remote) else a })) }
        persist()
    }
    private fun retryUpload(id: String) {
        if (id in uploads) return
        val attachment = state.value.draft.attachments.firstOrNull { it.id == id && it.remoteId == null } ?: return
        mutable.update { it.copy(uploads = it.uploads + (id to 0f)) }
        val task = scope.launch(start = CoroutineStart.LAZY) {
            try { uploadSlots.withPermit { uploadBytes(attachment, attachmentBytes(id)) } }
            catch (cancel: CancellationException) { throw cancel }
            catch (e: Exception) { uploadFailed(attachment, e) }
            finally { uploads.remove(id); mutable.update { it.copy(uploads = it.uploads - id) } }
        }
        uploads[id] = task; task.start()
    }
    /** Uploads that failed since the composer opened: a send waiting on its uploads stops when one fails while it waits. */
    private var uploadFailures = 0
    /** A failed upload drops its chip and says so in the error line above the box, as iOS does (ConsoleModel.attach): "Upload failed —
     * notes.pdf: the connection dropped". Picking the file again is the retry. */
    private fun uploadFailed(attachment: StagedAttachment, e: Exception, upload: Boolean = true) {
        val name = state.value.draft.attachments.firstOrNull { it.id == attachment.id }?.name ?: return
        uploadFailures++
        uploads.remove(attachment.id) // this upload's own job: removing the chip must not cancel the job reporting it
        removeAttachment(attachment.id)
        mutable.update { it.copy(error = if (upload) l10n.t(Sessions.composerUploadFailed, mapOf("name" to name, "reason" to uploadFailure(e)))
            else uploadFailure(e)) }
    }
    /** Why, in APIClient.failureReason's words: the server's own, a dropped connection, or what the device said (a file it can't read). */
    private fun uploadFailure(e: Exception): String = when (e) {
        is ApiError -> e.messages.joinToString("; ").ifBlank { l10n.t(Sessions.approvalPressServerReturned, mapOf("status" to e.status)) }
        is NetworkException -> l10n.t(Sessions.composerConnectionDropped)
        is IllegalStateException, is IllegalArgumentException -> e.message?.trimEnd('.', '。') ?: l10n.t(Sessions.composerReplyUnreadable)
        else -> l10n.t(Sessions.composerReplyUnreadable)
    }
    fun removeAttachment(id: String) {
        uploads.remove(id)?.cancel()
        mutable.update { it.copy(draft = it.draft.copy(attachments = it.draft.attachments.filterNot { a -> a.id == id }),
            uploads = it.uploads - id) }
        launch { persist(); auth.writeData(handle, DataKind.DRAFT, "$key:attachment:$id", ByteArray(0)) }
    }

    /** [seedModel]: for a new session that names no model, the one it starts on — the last picked for its engine and credential.
     * [queueForNextTurn]: Send's other way while a turn runs (decided 2026-10-16, docs/mocks/steer-tray) — queued for the next turn
     * (`intent: NEXT_TURN`) instead of into this one. Otherwise no intent goes out and the server places the message as it always has. */
    fun send(seedModel: String? = null, queueForNextTurn: Boolean = false) {
        // A machine with no workspace sends nothing: its page is the setup card, which makes the workspace.
        if (target?.isMachineDraft == true) return
        if (!state.value.loaded || state.value.busy || state.value.waiting || state.value.draft.pending != null || state.value.draft.createdSessionId != null) return
        mutable.update { it.copy(waiting = true, error = null, notice = null) }
        launch {
            try {
                // Keep text editable while uploads finish. Failed or removed uploads cannot be silently sent: an upload that fails while
                // this waits stops the send, its chip gone and the error line saying why, and the words stay in the box.
                val failedBefore = uploadFailures
                while (uploads.isNotEmpty()) uploads.values.toList().joinAll()
                if (uploadFailures != failedBefore) { mutable.update { it.copy(waiting = false) }; return@launch }
                mutable.update { it.copy(busy = true, waiting = false) }
                val draft = state.value.draft
                check(draft.attachments.all { it.remoteId != null }) { l10n.t(Sessions.composerUploadsUnfinished) }
                val detail = api.detail() // Revalidate resume/capabilities at the actual send, not from cache.
                if (draft.text.trim().takeWhile { !it.isWhitespace() } == "/status") {
                    // The engine first, as the rows of iOS's status card name it (A07-19 (c), iOS cef3c3f83 `statusRows`).
                    val engineId = ProviderChoices.engine(JsonObject(detail + draft.resumeConfig), state.value.catalog?.providers.orEmpty())
                    val engine = ProviderEngines.cliName(engineId)
                    mutable.update { it.copy(draft = it.draft.copy(text = "", selectionStart = 0, selectionEnd = 0),
                        notice = l10n.t(Sessions.composerStatusLine, mapOf("engine" to engine, "provider" to detail.text("provider").orEmpty(),
                            "model" to detail.text("model").orEmpty(), "session" to (detail.text("status") ?: l10n.t(Common.newSession)),
                            "permission" to (detail.text("permissionMode") ?: CursorRuntime.unsetMode(engineId))))) }
                    persist(); return@launch
                }
                val door = door
                val endpoint = if (target != null) {
                    check(detail.flag("enabled") != false) { l10n.t(Sessions.composerWorkspaceDisabled) }
                    if (target.coordinatorFor != null) COORDINATOR_REPLACE + target.coordinatorFor
                    else if (target.chat != null && door != null) CHAT_CREATE + door.createPath.joinToString("/") else "create"
                } else sendEndpoint(detail, l10n)
                val raw = draft.text.trim()
                val shell = raw.startsWith("!")
                // `@title` and `#title` chips go out as the links the server expands at delivery (ComposerRefs).
                val content = if (shell) raw.drop(1).trim() else ComposerRefs.materialize(raw, draft.refs)
                if (content.isEmpty() && (shell || draft.attachments.isEmpty())) return@launch
                val id = UUID.randomUUID().toString()
                // D2: the unedited gloss goes with the optimizer's agent-language prompt as its translation — on a turn, a revive and
                // a new session's opening message alike. Send never waits for the optimizer: a press still out, or a sheet still open, goes.
                val optimizedTranslation = state.value.optimizer.optimizedTranslation(draft.text)
                cancelOptimize(); dismissOptimization()
                val body = PromptOptimizer.withOptimizedTranslation(if (endpoint.startsWith(CHAT_CREATE)) {
                    val config = state.value.draft.resumeConfig
                    door!!.createBody(content, id, if (config["model"] == null && seedModel != null) JsonObject(config + ("model" to JsonPrimitive(seedModel))) else config,
                        draft.attachments.mapNotNull { it.remoteId })
                } else if (endpoint.startsWith(COORDINATOR_REPLACE)) {
                    buildReplaceBody(detail, content, seedModel)
                } else if (target != null) {
                    buildCreateBody(detail, content, shell, draft.attachments, seedModel, id)
                } else buildJsonObject {
                    if (endpoint == "resume") {
                        draft.resumeConfig.filterKeys { it != "account" }.forEach { (k, v) -> put(k, v) }
                        draft.resumeConfig["account"]?.let { put("account", it) }
                    }
                    put("clientTurnId", id); put("content", content); put("kind", if (shell) "shell" else "message")
                    if (queueForNextTurn && endpoint == "turns") put("intent", "NEXT_TURN")
                    putJsonArray("attachmentIds") { draft.attachments.forEach { add(it.remoteId!!) } }
                    door?.turnExtra?.invoke()?.forEach { (k, v) -> put(k, v) }
                }, optimizedTranslation)
                // A person with no model of their own starts on Orbit's: at once after they accepted the free credit, else once they
                // answer the offer the message waits under.
                while (orbitRead?.isActive == true) orbitRead?.join()
                val orbit = if (endpoint == "create" && !shell) state.value.orbitStart else null
                val holds = orbit?.accepted == false
                // For restored drafts whose upload completed in a prior process, seed the image cache from the local draft bytes before showing PendingSend.
                draft.attachments.forEach { att ->
                    val remote = att.remoteId
                    if (remote != null && att.mime.startsWith("image/")) {
                        seedImage(remote) { runCatching { attachmentBytes(att.id) }.getOrNull() }
                    }
                }
                val pending = PendingSend(id, endpoint, if (orbit == null) body else if (holds) OrbitModels.unnamed(body) else orbit.over(body),
                    draft.text, draft.attachments, afterSeq = seenSeq)
                // The words leave the box for their bubble; whatever was typed or attached since the press stays.
                mutable.update { it.copy(draft = it.draft.afterSend(draft).copy(pending = pending, held = holds), sending = bubbled(endpoint) && !holds,
                    notSentReason = null, orbitRefused = null) }
                try { persist() } catch (e: Exception) {
                    // Nothing has left the device.
                    restoreUnsent(pending)
                    throw e
                }
                if (holds) heldHere = true else transmit(pending, firstAttempt = true)
                // The optimized text is spent.
                optimizer { it.sent() }
            } finally { mutable.update { it.copy(busy = false, waiting = false, sending = false) } }
        }
    }
    // Orbit's own models (docs/orbit-models-design.md §3; web WorkspaceView `orbitStart`, `releaseHeld`).
    private var orbitRead: Job? = null
    private var orbitRunner: String? = null
    /** The held message was sent in this run of the app. One an earlier run left is not sent without a press. */
    private var heldHere = false

    /** Asks whether a first message on [runnerId] is offered Orbit's models: as the page opens, when it is back in front, and while it
     * shows the ways to connect a model. A read that fails keeps what is known of this machine. */
    fun readOrbitOffer(runnerId: String) {
        if (target == null || target.workspaceId.isEmpty() || target.chat != null || target.coordinatorFor != null) return
        orbitRead?.cancel()
        if (orbitRunner != runnerId) { orbitRunner = runnerId; mutable.update { it.copy(orbit = null) } }
        orbitRead = scope.launch {
            val orbit = try { api.orbitStart(runnerId) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { return@launch }
            withTimeoutOrNull(10_000) { state.first { it.loaded } } ?: return@launch
            mutable.update { it.copy(orbit = orbit) }
            // Answered elsewhere while the message waited: accepted, it goes on Orbit's model; a model connected, as any message goes.
            if (state.value.draft.held && orbit?.accepted != false) releaseHeld(pressed = false) { orbit?.over(it) ?: it }
        }
    }

    /** The card's Start free: the free credit, then the held message. A refusal leaves it held, with why on the card. */
    fun startOnOrbit() {
        val orbit = state.value.orbit ?: return
        if (state.value.orbitStarting || !state.value.draft.held) return
        mutable.update { it.copy(orbitStarting = true, orbitRefused = null) }
        scope.launch {
            try {
                api.acceptOrbitCredit()
                mutable.update { it.copy(orbit = orbit.copy(accepted = true)) }
                releaseHeld(pressed = true) { orbit.over(it) }
            } catch (cancel: CancellationException) { throw cancel }
            catch (e: Exception) { mutable.update { it.copy(orbitRefused = failure(e)) } }
            finally { mutable.update { it.copy(orbitStarting = false) } }
        }
    }

    /** A sign-in from the card landed: the held message goes on that engine. */
    fun signedInForHeld(engine: String) = releaseHeld(pressed = true) {
        JsonObject(it + mapOf("engine" to JsonPrimitive(engine), "provider" to JsonPrimitive(engine)))
    }

    /** Sends the held message, once: whoever takes the hold off sends it. One left by an earlier run, with no press now, becomes an
     * ordinary Not sent message instead. */
    private fun releaseHeld(pressed: Boolean, named: (JsonObject) -> JsonObject) {
        val sends = pressed || heldHere
        var taken: PendingSend? = null
        mutable.update { now ->
            taken = now.draft.pending?.takeIf { now.draft.held }?.let { it.copy(body = named(it.body)) }
            if (taken == null) now else now.copy(draft = now.draft.copy(pending = taken, held = false), busy = sends, sending = sends, error = null)
        }
        val pending = taken ?: return
        heldHere = false
        launch { try { persist(); if (sends) transmit(pending) } finally { if (sends) mutable.update { it.copy(busy = false, sending = false) } } }
    }

    /** A message the box never held — the auto-retry card's Continue (A07-12) — sent as anything typed is: written to the outbox
     * before the POST, replayed under the same clientTurnId, and handed back to the box only if the server refuses it. With [model] —
     * the provider-error card's "Continue on <model>" — it goes out on that model, which the session then stays on. */
    suspend fun sendMessage(text: String, model: String? = null) {
        if (!state.value.loaded || state.value.busy || state.value.waiting || state.value.draft.pending != null || target != null) return
        mutable.update { it.copy(busy = true, error = null, notice = null) }
        try {
            val endpoint = sendEndpoint(api.detail(), l10n)
            // A turn on a running session names no model: the session moves onto it first, as the model menu moves it.
            if (model != null && endpoint != "resume") api.mutation("config", buildJsonObject { put("model", model) }, HttpMethod.PATCH)
            val config = state.value.draft.resumeConfig
            val id = UUID.randomUUID().toString()
            val body = buildJsonObject {
                if (endpoint == "resume") {
                    config.filterKeys { it != "account" }.forEach { (k, v) -> put(k, v) }; config["account"]?.let { put("account", it) }
                    model?.let { put("model", it) }
                }
                put("clientTurnId", id); put("content", text); put("kind", "message"); putJsonArray("attachmentIds") {}
            }
            val pending = PendingSend(id, endpoint, body, text, afterSeq = seenSeq)
            mutable.update { it.copy(draft = it.draft.copy(pending = pending), sending = true, notSentReason = null) }
            try { persist() } catch (e: Exception) { mutable.update { it.copy(draft = it.draft.copy(pending = null)) }; throw e }
            transmit(pending, firstAttempt = true)
        } finally { mutable.update { it.copy(busy = false, sending = false) } }
    }
    /** The context dialog's Compact (board 03): the engine's `/compact`, sent as [sendMessage] sends, a refusal shown as the box's. */
    fun compact() { launch { sendMessage(CoordinatorHandoffCopy.COMPACT_COMMAND) } }
    fun retrySend() {
        if (state.value.busy || state.value.waiting) return
        if (state.value.acknowledgementPending) {
            mutable.update { it.copy(busy = true, error = null) }
            launch {
                try { persist(); mutable.update { it.copy(acknowledgementPending = false) } }
                finally { mutable.update { it.copy(busy = false) } }
            }
            return
        }
        val pending = state.value.draft.pending?.takeUnless { state.value.draft.held } ?: return
        // A chat door's create has no idempotency contract: never replay it into a second chat. POST /sessions does (clientRequestId).
        if (!bubbled(pending.endpoint)) return
        // The bubble reads Sending… again from the press, under the same key.
        mutable.update { it.copy(busy = true, error = null, sending = true, notSentReason = null) }
        launch { try { persist(); transmit(pending) } finally { mutable.update { it.copy(busy = false, sending = false) } } }
    }
    /** The Not sent bubble's Put back in the composer (web `putBack`): its words back in the box under anything typed since, its files
     * with them, and the outbox empty. Nothing is sent; a send from the box is a new message under a new key. */
    fun putBackUnsent() {
        val pending = state.value.draft.pending ?: return
        if (!state.value.loaded || state.value.sending || !bubbled(pending.endpoint)) return
        mutable.update { now ->
            if (now.draft.pending != pending) return@update now
            val under = if (pending.text.isBlank()) now.draft else now.draft.under(pending.text)
            now.copy(draft = under.copy(pending = null, held = false, attachments = now.draft.attachments + pending.attachments.filter { a ->
                now.draft.attachments.none { it.id == a.id } }), notSentReason = null)
        }
        launch { persist() }
    }
    /** The conversation as its page reads it now ([events], and the queue's [listed] turns): a Not sent message whose echo has landed
     * did reach the server — its answer was lost or ended at 20 s — so the echo replaces its bubble and the outbox lets it go; and the
     * message the server took last stops being drawn here once the conversation draws it. */
    fun settle(events: List<io.orbitd.android.core.realtime.RunEvent>, listed: List<JsonObject>) {
        val now = state.value
        now.sent?.takeIf { it.shownBy(listed, events) }?.let { sent -> mutable.update { if (it.sent == sent) it.copy(sent = null) else it } }
        val pending = now.draft.pending ?: return
        if (!now.loaded || now.sending || isCreate(pending.endpoint) || !echoed(pending.words, pending.afterSeq, events)) return
        mutable.update { if (it.draft.pending != pending) it else it.copy(draft = it.draft.copy(pending = null, resumeConfig = JsonObject(emptyMap())),
            notSentReason = null, switchNote = null) }
        launch {
            persist()
            pending.attachments.forEach { auth.writeData(handle, DataKind.DRAFT, "$key:attachment:${it.id}", ByteArray(0)) }
        }
    }
    private fun restoreUnsent(pending: PendingSend) {
        mutable.update { it.copy(draft = it.draft.copy(pending = null, held = false, text = pending.text + it.draft.text,
            selectionStart = pending.text.length, selectionEnd = pending.text.length,
            attachments = pending.attachments + it.draft.attachments)) }
    }
    /** The box once [sent]'s words have left it for their bubble: emptied of them and of its files, keeping what came after the press. */
    private fun ComposerDraft.afterSend(sent: ComposerDraft): ComposerDraft {
        val rest = if (text == sent.text) "" else if (text.startsWith(sent.text)) text.removePrefix(sent.text).trimStart() else text
        return copy(text = rest, selectionStart = rest.length, selectionEnd = rest.length,
            attachments = attachments.filter { a -> sent.attachments.none { it.id == a.id } })
    }
    /**
     * One POST of [pending]. A message into a session is drawn by its bubble (docs/mocks/composer-sending-bubble): `Sending…` while the
     * request is out, and `Not sent` — with why — when the server refuses it or has not answered in 20 s, at which point the request is
     * ended (owner decision 3, as web's `answerDeadline`). Either way it stays in the outbox for Retry, under the same clientTurnId, and
     * is never put back by itself. A refusal with a card of its own (a task held by another run) keeps today's handling: a refused first
     * POST — which proves the message was not taken — puts the words back in the box, and the refusal goes on to its card. A chat door's create
     * keeps today's handling throughout; POST /sessions is drawn and retried as a message is, its clientRequestId making a repeat safe.
     */
    private suspend fun transmit(pending: PendingSend, firstAttempt: Boolean = false) {
        val bubble = bubbled(pending.endpoint)
        if (bubble) mutable.update { it.copy(sending = true, notSentReason = null) }
        val accepted = try {
            // OkHttp's own 10 s read timeout would end a slow answer first, as "Can't reach Orbit": the transport waits past the
            // deadline, so the 20 s rule is the one that ends it.
            if (bubble) withTimeout(PendingSendCopy.ANSWER_TIMEOUT_MS) {
                api.mutation(pending.endpoint, pending.body, answerSeconds = PendingSendCopy.ANSWER_TIMEOUT_MS / 1000 + 10)
            }
            else api.mutation(pending.endpoint, pending.body)
        } catch (late: TimeoutCancellationException) {
            mutable.update { it.copy(sending = false, notSentReason = l10n.t(Sessions.messageNotAnswered)) }
            return
        } catch (cancel: CancellationException) {
            if (bubble) mutable.update { it.copy(sending = false) }
            throw cancel
        } catch (e: Exception) {
            val ownCard = e is ApiError && io.orbitd.android.tasks.TaskRunHandoff.readConflict(e) != null
            if (bubble && !ownCard) {
                mutable.update { it.copy(sending = false, notSentReason = failure(e)) }
                return
            }
            if (bubble) mutable.update { it.copy(sending = false) }
            // A refusal of the first POST proves this operation was not accepted. A later refusal
            // (e.g. access revoked after a lost ACK) cannot disprove an earlier accepted request.
            if (e is ApiError && firstAttempt && e.status in setOf(400, 403, 404, 409, 413, 422)) {
                restoreUnsent(pending)
                persist()
            }
            throw e
        }
        // An accepted send never prints a "Message queued." / "Message accepted." line above the box (iOS `ConsoleModel` / `ConsoleView`):
        // the bubble in the transcript, the pending tray, or the opened session already shows where it went. Only a turn routed to another
        // session leaves a line here.
        val note = accepted.text("routedToSessionId")?.let { l10n.t(Sessions.composerSentToSession, mapOf("session" to it)) }
        // Persist acknowledgement before removing the retry. If disk fails, replay is still safe.
        val previous = state.value.draft
        val created = if (isCreate(pending.endpoint))
            accepted.text("id") ?: accepted.text("sessionId") ?: error(l10n.t(Sessions.composerCreatedWithoutId)) else null
        // Taken: the bubble is the ordinary one until the queue or the echo draws the message — not a steer or a queued follow-up,
        // which the tray draws, nor a message routed to another session, nor a `!` command, which has no echo.
        val sent = accepted.text("turnId")?.takeIf { bubble && accepted.text("routedToSessionId") == null && accepted.text("kind") != "steer" &&
            accepted.text("placement") != "queued" && pending.body.text("kind") != "shell" }?.let { SentMessage(it, pending.words, pending.attachments, pending.afterSeq) }
        val createdSeed = created?.let { id ->
            // A replaced coordinator opens on the platform's words; the owner's are queued after them, so they are no opening.
            val opening = if (bubble && !pending.endpoint.startsWith(COORDINATOR_REPLACE) && pending.body.flag("shell") != true &&
                (pending.words.isNotBlank() || pending.attachments.isNotEmpty()))
                SentMessage("", pending.words, pending.attachments, afterSeq = 0L, opening = true) else null
            CreatedSessionSeed(id, accepted, opening, state.value.catalog)
        }
        mutable.update { it.copy(draft = it.draft.copy(pending = null, resumeConfig = JsonObject(emptyMap()), createdSessionId = created),
            acknowledgementPending = created != null, sending = false, notSentReason = null, sent = sent ?: it.sent,
            createdSeed = createdSeed ?: it.createdSeed) }
        try { persist() } catch (e: Exception) {
            // Once create returned an id, retry only its local ACK. Never turn known success back
            // into an ambiguous create or POST it again. Navigation waits for the durable ACK.
            if (created == null) mutable.update { it.copy(draft = it.draft.copy(pending = pending, resumeConfig = previous.resumeConfig), sent = null) }
            throw e
        }
        // The provider pick has done what its line said it would.
        mutable.update { it.copy(notice = note, error = null, acknowledgementPending = false, switchNote = null) }
        pending.attachments.forEach { auth.writeData(handle, DataKind.DRAFT, "$key:attachment:${it.id}", ByteArray(0)) }
        refresh()
    }
    /** What a Retry re-sends with (RetryIdentityDto, iOS 163e67872): the provider picked here for the next turn, with its engine and
     * its account — so the re-send runs there, as a send would. Nothing picked, the body is empty and the re-send goes where the
     * session is. */
    /** The session went on with another engine: what was held for its next turn was the engine's it left. */
    fun engineSwitched() {
        mutable.update { it.copy(draft = it.draft.copy(resumeConfig = JsonObject(
            it.draft.resumeConfig - setOf("provider", "engine", "account", "model", "effort")))) }
        launch { persist() }
    }
    fun retryIdentity(): JsonObject = retryIdentityOf(state.value.draft.resumeConfig)
    /** The failed message again, through the retry door: the server re-sends it under a key of its own, so a second press is the
     * turn already queued. */
    fun retryFailed() = control("retry-message", body = retryIdentity())
    /** The composer's Stop (A07-20; iOS f4e1b0efa `ConsoleModel.interrupt`; web `lib/stopAnswer.ts`): the turn, and the background work
     * the session left running with it — the runner's jobs, a dev server or watcher among them, and the engine's own shells, Monitors
     * and background workflows. The session is not ended: its next turn runs in it. The one interrupt that asks for this; a bare one
     * kills nothing. A Stop that meets the moment the next turn is still starting is refused `SESSION_NEXT_TURN_STARTING` (409,
     * `retryPolicy: SAFE`); retry automatically after `retryAfterSeconds` until the stop lands or the ceiling passes, rather than
     * surfacing "the next turn is already starting" above the composer. */
    fun stop() {
        if (state.value.busy || state.value.waiting) return
        mutable.update { it.copy(busy = true, error = null) }
        launch {
            try {
                api.detail()
                val body = buildJsonObject { put("stopBackgroundWork", true) }
                withTimeout(STOP_RETRY_CEILING_MS) {
                    while (true) {
                        try {
                            api.mutation("interrupt", body, HttpMethod.POST)
                            break
                        } catch (e: ApiError) {
                            if (e.code != NEXT_TURN_STARTING_CODE) throw e
                            val retryAfterSec = ((e.body as? JsonObject)?.get("retryAfterSeconds") as? JsonPrimitive)?.longOrNull
                                ?.coerceAtLeast(1L) ?: DEFAULT_STOP_RETRY_SECONDS
                            delay(retryAfterSec * 1_000L)
                        }
                    }
                }
                mutable.update { it.copy(notice = l10n.t(Sessions.composerStopRequested)) }
                refresh()
            } catch (_: TimeoutCancellationException) {
                mutable.update { it.copy(error = l10n.t(Sessions.composerStopFailedRetry)) }
                refresh()
            } finally { mutable.update { it.copy(busy = false) } }
        }
    }
    /** Settings › Translation's doors on one message (`turns/:id/translation/retry`, `…/send-as-written`, `events/:seq/translation/retry`):
     * a press of their own, which neither waits for the box nor holds it — a message can be sent while another one's translation is
     * retried — and goes once while it is out. What came of it arrives on the session's stream; a refusal is the box's error. */
    private val translationPresses = java.util.concurrent.ConcurrentHashMap.newKeySet<String>()
    fun translationAction(endpoint: String) {
        if (!translationPresses.add(endpoint)) return
        launch {
            try { api.mutation(endpoint, null, HttpMethod.POST); refresh() }
            finally { translationPresses.remove(endpoint) }
        }
    }
    fun control(endpoint: String, method: HttpMethod = HttpMethod.POST, body: JsonObject? = null) {
        if (state.value.busy || state.value.waiting) return
        mutable.update { it.copy(busy = true, error = null) }
        launch {
            try {
                api.detail() // Auth and permission preflight; the mutation remains authoritative.
                api.mutation(endpoint, body, method)
                mutable.update { it.copy(notice = l10n.t(if (endpoint == "interrupt") Sessions.composerStopRequested else Sessions.composerRequestAccepted)) }
                refresh()
            } finally { mutable.update { it.copy(busy = false) } }
        }
    }

    /**
     * The tray's Withdraw (DELETE …/turns/:turnId; web `withdrawSteer` and `cancelQueued`, iOS `ConsoleModel`'s): a message queued for
     * the next turn, or a [steer] nothing has read yet — the server deletes one no runner has taken, and asks the runner holding one to
     * have its engine drop it. Taken back, its [words] return to the box under any draft: an explicit press, so a draft keeps its place
     * above them. Its pictures and files are not staged again: the box holds only what this device staged. Too late is an answer, not a
     * failure — the agent on [engine] read it first, and it is part of the turn.
     *
     * [files] are staged again too, read before the DELETE since the server drops them with the turn; [refused] is the one line a
     * failure is said with, in place of the tray's ([cancelHeld]).
     */
    fun withdraw(turnId: String, words: String?, steer: Boolean, engine: String, files: List<StagedAttachment> = emptyList(),
        refused: String? = null) {
        val id = ObjectId.canonical(turnId) ?: turnId
        if (id in state.value.withdrawing || id in state.value.withdrawn) return
        mutable.update { it.copy(withdrawing = it.withdrawing + id) }
        launch {
            try {
                val kept = try {
                    files.map { it to api.attachment(it.id) }.also { api.mutation("turns/$turnId", method = HttpMethod.DELETE) }
                }
                catch (cancel: CancellationException) { throw cancel }
                catch (e: Exception) {
                    when {
                        refused != null -> OrbitToasts.show(refused, detail = failure(e), tone = ToastTone.ERROR)
                        e is ApiError && e.code == "STEER_ALREADY_READ" ->
                            OrbitToasts.show(tray.tooLate, detail = tray.alreadyRead(engine), tone = ToastTone.INFO)
                        !steer -> OrbitToasts.show(tray.alreadyProcessing, tone = ToastTone.INFO)
                        else -> OrbitToasts.show(tray.couldntWithdraw, detail = failure(e), tone = ToastTone.ERROR)
                    }
                    return@launch
                }
                val restores = !words.isNullOrBlank() && state.value.loaded
                mutable.update { it.copy(withdrawn = it.withdrawn + id, draft = if (restores) it.draft.under(words!!) else it.draft) }
                if (restores) persist()
                kept.forEach { (file, bytes) ->
                    val staged = file.copy(id = UUID.randomUUID().toString(), size = bytes.size)
                    importAttachment(staged, { staged to bytes }, {})
                }
                refresh()
            } finally { mutable.update { it.copy(withdrawing = it.withdrawing - id) } }
        }
    }

    /** Cancel under a message whose translation failed: [withdraw], once the box is there to take it back. */
    fun cancelHeld(turnId: String, words: String, files: List<StagedAttachment>) {
        if (state.value.loaded) withdraw(turnId, words, steer = false, engine = "", files = files, refused = l10n.t(Sessions.transcriptCancelFailed))
    }

    /** The tray's Steer (POST …/turns/:turnId/steer; web and iOS `steerQueued`): a message queued for the next turn sent into the one
     * running now, as the steer it would have been. With no turn left to join, or an engine or runner that cannot take one, it stays
     * queued, and the reader is told so in their terms. */
    fun steer(turnId: String) {
        val id = ObjectId.canonical(turnId) ?: turnId
        if (id in state.value.steering) return
        mutable.update { it.copy(steering = it.steering + id) }
        launch {
            try {
                try { api.mutation("turns/$turnId/steer") }
                catch (cancel: CancellationException) { throw cancel }
                catch (e: Exception) {
                    if (e is ApiError && e.code == "CURRENT_WORK_UNAVAILABLE") OrbitToasts.show(tray.steerRefused,
                        detail = tray.steerRefusal((e.body as? JsonObject)?.text("reason")), tone = ToastTone.INFO)
                    else OrbitToasts.show(tray.steerRefused, detail = failure(e), tone = ToastTone.ERROR)
                    return@launch
                }
                mutable.update { it.copy(steered = it.steered + id) }
                refresh()
            } finally { mutable.update { it.copy(steering = it.steering - id) } }
        }
    }
    /**
     * Put back in the composer (web `restoreUndelivered`, and `takeBackUndelivered` for a receipt): the words of a steer or failed
     * pre-echo message that was not delivered, back in the box under any draft as Withdraw returns them — an explicit press, so a
     * draft keeps its place above them. Nothing is sent. A steer known only from the server's receipt names its turn ([discard]),
     * which is then discarded (DELETE …/turns/:turnId) and its row gone from the tail; one the server keeps is said, and the words
     * stay in the box. Remote [files] from a failed pre-echo message are re-staged into the draft best-effort (and cached locally
     * for thumbnails/previews) without re-uploading.
     */
    fun putBack(words: String, discard: String? = null, files: List<StagedAttachment> = emptyList()) {
        if (!state.value.loaded || (words.isBlank() && discard == null && files.isEmpty())) return
        val id = discard?.let { ObjectId.canonical(it) ?: it }
        if (id != null && (id in state.value.withdrawing || id in state.value.withdrawn)) return
        mutable.update { it.copy(draft = if (words.isBlank()) it.draft else it.draft.under(words.trim()),
            withdrawing = if (id == null) it.withdrawing else it.withdrawing + id) }
        launch {
            try {
                if (words.isNotBlank()) persist()
                if (files.isNotEmpty()) {
                    var stagedAny = false
                    for (file in files) {
                        val remoteId = file.remoteId ?: file.id
                        if (state.value.draft.attachments.any { it.remoteId == remoteId }) continue
                        val localId = UUID.randomUUID().toString()
                        val bytes = runCatching { api.attachment(remoteId) }.getOrNull()?.takeIf { it.isNotEmpty() }
                        if (bytes != null) {
                            runCatching { auth.writeData(handle, DataKind.DRAFT, "$key:attachment:$localId", bytes) }
                            if (file.mime.startsWith("image/")) seedImage(remoteId) { bytes }
                        }
                        val staged = StagedAttachment(
                            id = localId,
                            name = file.name,
                            mime = file.mime,
                            size = bytes?.size ?: file.size,
                            remoteId = remoteId,
                        )
                        mutable.update { now ->
                            if (now.draft.attachments.any { it.remoteId == remoteId }) now
                            else now.copy(draft = now.draft.copy(attachments = now.draft.attachments + staged))
                        }
                        stagedAny = true
                    }
                    if (stagedAny) persist()
                }
                if (discard == null) return@launch
                try { api.mutation("turns/$discard", method = HttpMethod.DELETE) }
                catch (cancel: CancellationException) { throw cancel }
                catch (e: Exception) { OrbitToasts.show(l10n.t(Sessions.trayCouldNotDiscard), detail = failure(e), tone = ToastTone.ERROR); return@launch }
                mutable.update { it.copy(withdrawn = it.withdrawn + id!!) }
                refresh()
            } finally { if (id != null) mutable.update { it.copy(withdrawing = it.withdrawing - id) } }
        }
    }
    private fun failure(e: Exception) = TeamAccounts.refusal(e) ?: if (e is ApiError) e.messages.firstOrNull() ?: directoryError(e, l10n) else directoryError(e, l10n)
    /** [words] back in the box under what it holds, the cursor after them. */
    private fun ComposerDraft.under(words: String): ComposerDraft {
        val next = if (text.isBlank()) words else "$text\n\n$words"
        return copy(text = next, selectionStart = next.length, selectionEnd = next.length)
    }

    fun loadCatalog() {
        if (state.value.catalogLoading) return
        catalogFetched = true
        // Preserve any already-loaded catalog while refreshing in the background so tapping the model chip never flashes a spinner.
        mutable.update { it.copy(catalogLoading = true, catalogError = null) }
        launch {
            try {
                // A draft's machine pick (§9.4) is the runner its catalog is read from; Auto reads the recommended machine's.
                val catalog = threeTries { api.catalog(ComposerMachine.withPick(api.detail(), state.value.draft.resumeConfig)) }
                mutable.update { it.copy(catalog = catalog, catalogError = null) }
                onCatalogLoaded(catalog)
            } catch (e: Exception) {
                if (e is CancellationException) throw e
                // A workspace with no machine to read says so (§9.4), not that Orbit could not be reached.
                mutable.update { if (it.catalog != null) it else it.copy(catalogError = if (e.message == l10n.t(Sessions.consoleMachinesNone)) e.message else directoryError(e, l10n)) }
            } finally {
                mutable.update { it.copy(catalogLoading = false) }
            }
        }
    }
    /** The session's runner row again, once a minute while the session streams and on each reconnect (A07-18, iOS bc790273c
     * `refreshRunner`), for what the catalogue on screen reads off it — the context window, the model menu, the quotas; a catalogue
     * whose opening read failed is read whole. Quiet: a read that fails keeps what is shown, and nothing is read for a catalogue
     * nothing has asked for. */
    suspend fun refreshCatalog() {
        val now = state.value
        if (now.catalogLoading) return
        val shown = now.catalog
        try {
            if (shown != null) {
                val runner = api.runner(shown.runner.text("id")) ?: return
                val updated = shown.copy(runner = runner)
                mutable.update { if (it.catalog !== shown) it else it.copy(catalog = updated) }
                onCatalogLoaded(updated)
            } else if (now.catalogError != null) {
                val catalog = api.catalog(ComposerMachine.withPick(api.detail(), now.draft.resumeConfig))
                mutable.update { if (it.catalogLoading || it.catalog != null) it else it.copy(catalog = catalog, catalogError = null) }
                onCatalogLoaded(catalog)
            }
        } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { }
    }
    /** A provider is never written without its engine (docs/provider-engine-contract.md §3.5, §6.1): the session's own, which a
     * switch never changes, or — for a draft — the engine the provider was picked under, else the provider's default. */
    private fun withEngine(values: JsonObject, detail: JsonObject): JsonObject {
        val provider = values.text("provider") ?: return values
        if (values["engine"] != null) return values
        val engine = (if (target == null) detail.text("engine") else null) ?: state.value.catalog?.providerEngines(provider)?.firstOrNull() ?: return values
        return JsonObject(values + ("engine" to JsonPrimitive(engine)))
    }
    private suspend fun draftOrSessionDetail(): JsonObject = if (target?.isMachineDraft == true) {
        runCatching { api.detail() }.getOrElse {
            val runner = state.value.catalog?.runner
            MachineSetup.machineDraft(
                target.runnerId.orEmpty(),
                runner?.let(RunnerPage::displayName) ?: target.runnerId.orEmpty(),
                runner?.let(MachineSetup::firstEngineOn) ?: ProviderEngines.CLAUDE,
            )
        }
    } else api.detail()

    /** A coordinator draft's Send (board coordinator-replace-model ⑦): where the next coordinator runs, what the draft shows it
     *  running on — engine, credential, model and effort — and the owner's words, which the server queues after its opening. */
    private fun buildReplaceBody(detail: JsonObject, content: String, seedModel: String?): JsonObject {
        val config = state.value.draft.resumeConfig
        val effective = JsonObject(detail + config)
        val engine = state.value.catalog?.engineOf(effective)
            ?: ProviderEngines.sessionEngine(effective.text("engine") ?: effective.text("lastEngine"), effective.text("provider"), emptyList())
        val provider = config.text("provider") ?: detail.text("lastProvider") ?: detail.text("provider")
        return buildJsonObject {
            put("workspaceId", target!!.workspaceId)
            putJsonObject("successor") {
                put("engine", engine)
                provider?.let { put("provider", it) }
                (config.text("model") ?: seedModel)?.let { put("model", it) }
                config.text("effort")?.takeIf { it.isNotEmpty() }?.let { put("effort", it) }
            }
            put("message", content)
        }
    }

    private fun buildCreateBody(
        detail: JsonObject,
        content: String,
        shell: Boolean,
        attachments: List<StagedAttachment>,
        seedModel: String?,
        clientRequestId: String,
    ): JsonObject {
        val config = state.value.draft.resumeConfig
        return buildJsonObject {
            config.filterKeys { it != "account" && it != ComposerMachine.PICK }.forEach { (k, v) -> put(k, v) }
            if (config["model"] == null) seedModel?.let { put("model", it) }
            // Auto sends no machine and the server places the session in priority order; only an explicit pick of a machine still
            // attached pins it there (docs/workspace-machines-design.md §9.4).
            ComposerMachine.override(config, ComposerMachine.machines(detail))?.let { put(ComposerMachine.PICK, it.runnerId) }
            // The press's PendingSend id: POST /sessions answers a repeat of it with the session the first made, so Retry is safe.
            put("clientRequestId", clientRequestId)
            put("workspaceId", target!!.workspaceId)
            target.folderId?.let { put("folderId", it) }
            put("prompt", content)
            put("shell", shell)
            config.text("account")?.let { account ->
                val provider = config.text("provider") ?: detail.text("lastProvider") ?: detail.text("provider")
                if (provider != null && RunnerPage.keepsAccounts(provider) && account != "automatic") {
                    put("${provider}Account", account)
                }
            }
            putJsonArray("attachmentIds") { attachments.mapNotNull { it.remoteId }.forEach { add(it) } }
        }
    }

    fun config(requested: JsonObject, accountOnly: Boolean = false) {
        if (state.value.busy || state.value.waiting || state.value.draft.pending != null || state.value.draft.createdSessionId != null) return
        mutable.update { it.copy(busy = true, error = null) }
        launch {
            try {
                val detail = draftOrSessionDetail()
                val values = withEngine(requested, detail)
                // A provider picked for the session says what it will do and when, in place of the line that only said it was kept.
                val note = switchNote(detail, values)
                if (target != null || terminal(detail) && !accountOnly) {
                    mutable.update {
                        val config = it.draft.resumeConfig
                        val changedProvider = values.text("provider")?.let { provider -> provider != (config.text("provider") ?: detail.text("provider")) } == true
                        it.copy(draft = it.draft.copy(resumeConfig = JsonObject((if (changedProvider) config - "account" else config) + values)),
                            notice = if (note != null) null else l10n.t(if (target == null) Sessions.composerAppliesOnResume else Sessions.composerAppliesOnStart),
                            switchNote = note ?: it.switchNote)
                    }
                    persist()
                } else {
                    api.mutation(if (accountOnly) "account" else "config", values, HttpMethod.PATCH)
                    mutable.update { it.copy(notice = if (note != null) null else l10n.t(Sessions.composerSelectionSaved), switchNote = note ?: it.switchNote) }; refresh()
                }
            } finally { mutable.update { it.copy(busy = false) } }
        }
    }
    /** What a provider picked for the session will do, and when (A07-19 (a), iOS e6295abe7/6f3083272 `providerSwitchNote`): said by the
     * names of the credential it is on — or a pick already held for it — and the one picked, over a session still going as the turn
     * in flight finishing on the one and the next on the other. None for a draft, a pick of what it is already on, or before the
     * catalogue that names them is read. A session held for its runner's Claude region has nothing in flight: its waiting message runs on
     * the pick (OrbitKit ConsoleModel `liveRun: isLive && !regionHeld`). */
    private fun switchNote(detail: JsonObject, values: JsonObject): String? {
        if (target != null) return null
        val to = values.text("provider") ?: return null
        val from = state.value.draft.resumeConfig.text("provider") ?: detail.text("provider") ?: return null
        val catalog = state.value.catalog ?: return null
        val engine = values.text("engine") ?: catalog.engineOf(detail)
        return EngineCopy.switchNote(catalog.providerName(engine, from), catalog.providerName(engine, to),
            liveRun = !terminal(detail) && !ClaudeRegion.held(detail), l10n = l10n)
    }
    fun consumeCreated() { mutable.update { it.copy(draft = it.draft.copy(createdSessionId = null), notice = null, createdSeed = null) }; launch { persist() } }

    /** Adopts the catalog and opening message handed over by the draft that just created this session (iOS `adoptCreatedSession`). */
    fun adoptCreatedSeed(seed: CreatedSessionSeed) {
        mutable.update { now ->
            now.copy(catalog = now.catalog ?: seed.catalog, sent = now.sent ?: seed.opening)
        }
    }

    /** A pick made for this draft from elsewhere — a Cursor CLI quota card's "start a new session on Team" (the board's iOS 5 ⑧) — held as
     * if picked here, once the draft's saved copy is read: its engine, provider and account, the model left to the draft's own seed. */
    /** Words put in this draft from elsewhere — Save & clean's "Open in a new session" — as [putBack] does, once the saved copy is read. */
    fun putBackWhenLoaded(words: String) {
        launch {
            withTimeoutOrNull(10_000) { state.first { it.loaded } } ?: return@launch
            putBack(words)
        }
    }

    /** The draft's machine (§9.4): a runner pins its first message there, null is Auto, which sends none. An account picked was the
     * previous machine's, so it goes, and the catalog — engines, models, accounts — is read again from the machine now chosen. */
    fun pickMachine(runnerId: String?) {
        if (target == null || state.value.busy || state.value.draft.pending != null || state.value.draft.createdSessionId != null) return
        mutable.update {
            val rest = it.draft.resumeConfig - ComposerMachine.PICK - "account"
            it.copy(draft = it.draft.copy(resumeConfig = JsonObject(if (runnerId == null) rest else rest + (ComposerMachine.PICK to JsonPrimitive(runnerId)))))
        }
        launch { persist() }
        loadCatalog()
    }

    /** Who will see the session this draft starts, in a team. */
    fun pickVisibility(visibility: WorkVisibility) {
        if (target == null || state.value.draft.pending != null || state.value.draft.createdSessionId != null) return
        mutable.update { it.copy(draft = it.draft.copy(resumeConfig = JsonObject(it.draft.resumeConfig + ("visibility" to JsonPrimitive(visibility.wire))))) }
        launch { persist() }
    }

    fun hold(values: JsonObject) {
        launch {
            withTimeoutOrNull(10_000) { state.first { it.loaded } } ?: return@launch
            mutable.update { it.copy(draft = it.draft.copy(resumeConfig = JsonObject(it.draft.resumeConfig - "account" - "model" - "effort" + values))) }
            persist()
        }
    }

    private companion object {
        const val NEXT_TURN_STARTING_CODE = "SESSION_NEXT_TURN_STARTING"
        const val DEFAULT_STOP_RETRY_SECONDS = 2L
        /** Matches web `STOP_ANSWER_CEILING_MS` (`lib/stopAnswer.ts`). */
        const val STOP_RETRY_CEILING_MS = 35_000L
    }
}
