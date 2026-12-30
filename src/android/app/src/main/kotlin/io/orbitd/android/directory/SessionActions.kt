package io.orbitd.android.directory

import io.orbitd.android.OrbitApplication
import io.orbitd.android.cards.OwnerRequestStore
import io.orbitd.android.core.auth.AuthState
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.net.ApiError
import io.orbitd.android.projects.failureReason
import io.orbitd.android.toast.OrbitToasts
import io.orbitd.android.toast.ToastGlyph
import io.orbitd.android.toast.ToastTone
import io.orbitd.android.toast.ToastUndo
import io.orbitd.android.toast.toastTitle
import kotlinx.coroutines.CancellationException
import kotlinx.coroutines.CoroutineScope
import kotlinx.coroutines.Job
import kotlinx.coroutines.launch
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.JsonPrimitive
import kotlinx.serialization.json.contentOrNull

/**
 * A session's row actions and the toast each one leaves (iOS `AppModel.completeSession`, `moveSessionToOpen`,
 * `deleteSession`, `renameSession`, `moveSession`; A05-4): the request, then a toast naming the session — "Session
 * completed" or "Moved to Trash" with Undo, "Moved to Open", where a folder move went — or a pinned "Couldn't …" with
 * the server's words. Shared by the list's row menu, the session page's menu and a toast's Undo. [scope] outlives the
 * menu that asked; [changed] re-reads the lists once a write went through. A move to Trash holds its session out of every list
 * in [trashing] until [reread] — the directory read again behind the move — has landed.
 */
internal class SessionActions(private val api: DirectoryApi, private val scope: CoroutineScope, private val trashing: TrashingSessions,
    private val reread: suspend () -> Unit, private val changed: () -> Unit,
    /** How many questions a Complete of this session would withdraw ([OwnerRequests.questionsCompleteEnds]). */
    private val waitingQuestions: (String) -> Int = { 0 }, private val words: () -> OrbitL10n = { OrbitL10n(UiLanguage.EN) }) {
    private val l10n get() = words()

    constructor(api: DirectoryApi, app: OrbitApplication, changed: () -> Unit) :
        this(api, app.processScope, app.trashing, app.realtime::rereadDirectory, changed, { id ->
            val handle = (app.session.state.value as? AuthState.SignedIn)?.handle
            if (handle == null) 0 else OwnerRequestStore.of(app.session, handle, app.processScope).questionsCompleteEnds(id).size
        }, { app.l10nStore.l10n })

    /** [done] once it is: the session page asking takes itself away (iOS `dropIfOpen`). A session with a question waiting on the owner
     * asks first: Complete would withdraw it, and only [CompleteAsk]'s Complete and withdraw goes on; Keep it open sends nothing. */
    fun complete(id: String, title: String?, done: () -> Unit = {}): Job {
        val waiting = waitingQuestions(id)
        if (waiting == 0) return completeNow(id, title, false, done)
        CompleteAsk.show(CompleteAsk.Ask(id, waiting) { completeNow(id, title, true, done) })
        return Job().also { it.complete() }
    }

    private fun completeNow(id: String, title: String?, withdraw: Boolean, done: () -> Unit) = scope.launch {
        try {
            api.complete(id, withdraw)
            done()
            OrbitToasts.show(l10n.t(Sessions.listCompletedToast), toastTitle(title), id, canUndo = true)
        } catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { OrbitToasts.show(l10n.t(Sessions.listCompleteFailed), toastTitle(title), id, toastDetail(failure, l10n), ToastTone.ERROR) }
        changed()
    }

    /** Complete on a finished project's row (design §4.3, §3.6; iOS `AppModel.completeProjectSessions`): one press on the
     * server's project door moves its coordinator and every member still in Open to Completed; the lists are read again after. */
    fun completeProject(projectId: String, title: String?) = scope.launch {
        try { api.completeProject(projectId) }
        catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) {
            OrbitToasts.show(l10n.t(Sessions.listCompleteProjectFailed), toastTitle(title), detail = toastDetail(failure, l10n), tone = ToastTone.ERROR)
        }
        changed()
    }

    /** Pause on a running project's row (design §4.3; iOS `AppModel.pauseProject`): no confirmation, since it can be undone — the
     * toast says what still moves and its Undo is Resume. Runs already going finish. */
    fun pauseProject(row: SessionProjectRow) = scope.launch {
        try {
            api.pauseProject(row.projectId)
            OrbitToasts.show(ProjectPauseCopy.pausedTitle(l10n), toastTitle(row.title), detail = ProjectPauseCopy.pausedDetail(row.runningCount, l10n),
                undo = ToastUndo(ProjectPauseCopy.undoDescription(l10n)) { resumeProject(row.copy(pause = ProjectPause.NONE)) })
        } catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { refused(row.title, false, failure) }
        ProjectSidebarNudge.nudge()
        changed()
    }

    /** Resume on a paused row: the daily limit's door when that pause holds (never raising the limit, and saying so), else the
     * project's own. A resume of yours leaves no toast and no Undo; pausing again is one swipe. */
    fun resumeProject(row: SessionProjectRow) = resumeProject(row.projectId, row.title, row.pause)

    /** The same press from the project's sessions page. */
    fun resumeProject(projectId: String, title: String, pause: ProjectPause) = scope.launch {
        try {
            val episode = pause.fuseEpisodeId?.takeIf { pause.fusePaused }
            if (episode != null) {
                api.resumeFuse(projectId, episode)
                OrbitToasts.show(ProjectPauseCopy.resumedTitle(l10n), toastTitle(title), detail = ProjectPauseCopy.limitNotRaised(l10n))
            } else api.resumeProject(projectId)
        } catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { refused(title, true, failure) }
        ProjectSidebarNudge.nudge()
        changed()
    }

    private fun refused(title: String, resume: Boolean, failure: Exception) {
        val error = failure as? ApiError
        OrbitToasts.show(ProjectPauseCopy.couldNot(resume, l10n), toastTitle(title), tone = ToastTone.ERROR,
            detail = ProjectPauseCopy.refusal(resume, error?.status, error?.code, error?.messages?.joinToString("\n"), l10n) ?: toastDetail(failure, l10n))
    }

    /** Also every Undo: the server's `restore` clears both completion and trash. An Undo can come while the move to Trash is still
     * reading the lists again; the row is coming back, so nothing may keep it out now (iOS `moveSessionToOpen`). */
    fun restore(id: String, title: String?): Job {
        trashing.reveal(id)
        return act(id, title, l10n.t(Sessions.listMoveToOpenFailed)) {
            api.restore(id)
            OrbitToasts.show(l10n.t(Sessions.listMovedToOpen), toastTitle(title), id, tone = ToastTone.INFO)
        }
    }

    /**
     * The row leaves every list on the tap, and [left] takes the session page away with it, before the request goes (iOS
     * `deleteSession`, 62b7009ca). The toast comes as soon as the server has the move; the row stays held out until the directory
     * read behind the move has landed, since a read that left before it would bring the row back. A refusal lets it back at once,
     * says why, and reads the lists again.
     */
    fun trash(id: String, title: String?, left: () -> Unit = {}): Job {
        trashing.hide(id)
        left()
        return scope.launch {
            try { api.delete(id, false) }
            catch (cancel: CancellationException) { trashing.reveal(id); throw cancel }
            catch (failure: Exception) {
                trashing.reveal(id)
                OrbitToasts.show(l10n.t(Sessions.listMoveToTrashFailed), toastTitle(title), id, toastDetail(failure, l10n), ToastTone.ERROR)
                changed()
                return@launch
            }
            OrbitToasts.show(l10n.t(Sessions.listMovedToTrash), toastTitle(title), id, tone = ToastTone.NEUTRAL, glyph = ToastGlyph.TRASH, canUndo = true)
            changed()
            try { reread() } finally { trashing.reveal(id) }
        }
    }

    /** Pinned or not, with no toast either way, as iOS's: the row moves, or stays where it was. */
    fun pin(id: String, pinned: Boolean) = scope.launch {
        try { api.pin(id, pinned) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { return@launch }
        changed()
    }

    /** Pin or unpin a folder at the top of its workspace's list. */
    fun pinFolder(id: String, pinned: Boolean) = scope.launch {
        try { api.setFolderPinned(id, pinned) } catch (cancel: CancellationException) { throw cancel } catch (_: Exception) { return@launch }
        changed()
    }

    /** No toast once it is renamed: the new name on the row and the page says so. */
    fun rename(id: String, title: String?, name: String) = act(id, title, l10n.t(Sessions.listRenameFailed)) { api.rename(id, name) }

    /** Filed in [folder] of its workspace, or in none: where it went — or, filed in none, the folder it left. */
    fun file(id: String, title: String?, folder: MoveFolder?, from: MoveFolder?) = scope.launch {
        try {
            api.move(id, null, folder?.id)
            OrbitToasts.show(when {
                folder != null -> l10n.t(Sessions.folderMovedTo, mapOf("folder" to folder.name))
                from != null -> l10n.t(Sessions.folderMovedOut, mapOf("folder" to from.name))
                else -> l10n.t(Sessions.folderMovedOutOfFolder)
            }, toastTitle(title), id, tone = ToastTone.INFO, glyph = ToastGlyph.FOLDER)
        } catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) {
            OrbitToasts.show(l10n.t(Sessions.folderMoveFailed), toastTitle(title), id, failureReason(failure, l10n), ToastTone.ERROR)
        }
        changed()
    }

    private fun act(id: String, title: String?, failed: String, write: suspend () -> Unit) = scope.launch {
        try { write() }
        catch (cancel: CancellationException) { throw cancel }
        catch (failure: Exception) { OrbitToasts.show(failed, toastTitle(title), id, toastDetail(failure, l10n), ToastTone.ERROR) }
        changed()
    }

    companion object {
        /** The server's own words for a failure's diagnostic line, as web shows `e.message`; none when it sent none
         * (iOS `AppModel.toastDetail`). */
        fun toastDetail(failure: Throwable, l10n: OrbitL10n = OrbitL10n(UiLanguage.EN)): String? {
            val error = failure as? ApiError ?: return null
            if (error.status == 401) return l10n.t(Sessions.listSessionExpired)
            return error.messages.joinToString("\n").ifEmpty { null }
                ?: ((error.body as? JsonObject)?.get("error") as? JsonPrimitive)?.contentOrNull?.ifEmpty { null }
        }
    }
}
