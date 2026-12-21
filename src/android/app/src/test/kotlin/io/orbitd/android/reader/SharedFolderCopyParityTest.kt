package io.orbitd.android.reader

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.reader.WorktreeBarLogic.SharedFolder
import org.junit.Assert.assertEquals
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertNotNull
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/**
 * The notice of a session without a worktree says the web's words (docs/mocks/nogit-folder-notice): the web draws each from a catalog key
 * (`sessions.consoleSharedFolder*`) in `SessionOutputs.tsx` (the notice, `InitializeGitSteps`) or `WorkspaceView.tsx` (the confirmation,
 * the toasts), and [SharedFolderCopy] says that key's English — each sentence built around a folder or a workspace with one and without.
 * Held to the web rather than the Swift, which is changing alongside. A missing source fails, never skips.
 */
class SharedFolderCopyParityTest {
    private val root: File by lazy {
        val found = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }.firstOrNull { File(it, "src/web/src").isDirectory }
        assertNotNull("the repository root was not found above the test's working directory", found)
        found!!
    }
    /** A web component's source with every run of whitespace read as one space: its keys are the contract, not its wrapping. */
    private fun web(name: String) = File(root, "src/web/src/components/$name").also { assertTrue("$name is missing", it.isFile) }.readText()
        .replace(Regex("\\s+"), " ")
    private val outputs by lazy { web("SessionOutputs.tsx") }
    private val view by lazy { web("WorkspaceView.tsx") }
    private val c = SharedFolderCopy
    private val en = OrbitL10n(UiLanguage.EN)
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    private fun assertDraws(source: String, name: String, code: String) = assertTrue("$name no longer draws $code", source.contains(code))

    /** [key]'s English is [words], and its Chinese is not. */
    private fun assertSays(key: String, words: String, params: Map<String, Any> = emptyMap()) {
        assertEquals(key, en.t(key, params), words)
        assertNotEquals("$key has no Chinese", words, zh.t(key, params))
    }

    @Test fun theNoticeIsTheWebs() {
        assertDraws(outputs, "SessionOutputs.tsx",
            "segments(notGit ? '${Sessions.consoleSharedFolderNotGit}' : '${Sessions.consoleSharedFolderNoBranch}', { folder: path })")
        assertDraws(outputs, "SessionOutputs.tsx",
            "t(notGit ? '${Sessions.consoleSharedFolderNotGitHere}' : '${Sessions.consoleSharedFolderNoBranchHere}')")
        fun headline(notice: SharedFolder, path: String?) = c.headline(notice, path).toList().joinToString("")
        val folder = mapOf("folder" to "/home/alex/notes")
        assertSays(Sessions.consoleSharedFolderNotGit, headline(SharedFolder.NOT_GIT, "/home/alex/notes"), folder)
        assertSays(Sessions.consoleSharedFolderNoBranch, headline(SharedFolder.NO_BRANCH, "/home/alex/notes"), folder)
        assertSays(Sessions.consoleSharedFolderNotGitHere, headline(SharedFolder.NOT_GIT, null))
        assertSays(Sessions.consoleSharedFolderNoBranchHere, headline(SharedFolder.NO_BRANCH, null))
        assertDraws(outputs, "SessionOutputs.tsx",
            "t(notGit ? '${Sessions.consoleSharedFolderNotGitDetail}' : '${Sessions.consoleSharedFolderNoBranchDetail}')")
        assertDraws(outputs, "SessionOutputs.tsx", "aria-label={t(notGit ? '${Sessions.consoleSharedFolderKeep}' : '${Sessions.consoleSharedFolderHide}')}")
        assertDraws(outputs, "SessionOutputs.tsx", "{t('${Sessions.consoleSharedFolderInitialize}')}")
        assertSays(Sessions.consoleSharedFolderNotGitDetail, c.NOT_GIT_DETAIL)
        assertSays(Sessions.consoleSharedFolderNoBranchDetail, c.NO_BRANCH_DETAIL)
        assertSays(Sessions.consoleSharedFolderKeep, c.KEEP_PLAIN)
        assertSays(Sessions.consoleSharedFolderHide, c.HIDE_HERE)
        assertSays(Sessions.consoleSharedFolderInitialize, c.INITIALIZE)
    }

    @Test fun theConfirmationIsTheWebs() {
        assertDraws(view, "WorkspaceView.tsx", "title: t('${Sessions.consoleSharedFolderConfirmTitle}')")
        assertDraws(view, "WorkspaceView.tsx", "confirmText: t('${Sessions.consoleSharedFolderConfirm}')")
        assertSays(Sessions.consoleSharedFolderConfirmTitle, c.CONFIRM_TITLE)
        assertSays(Sessions.consoleSharedFolderConfirm, c.CONFIRM)
        assertDraws(outputs, "SessionOutputs.tsx",
            "workspace ? t('${Sessions.consoleSharedFolderWillIn}', { workspace }) : t('${Sessions.consoleSharedFolderWillHere}')")
        assertSays(Sessions.consoleSharedFolderWillIn, c.confirmLead("notes"), mapOf("workspace" to "notes"))
        assertSays(Sessions.consoleSharedFolderWillHere, c.confirmLead(null))
        val steps = listOf(Sessions.consoleSharedFolderStepInit, Sessions.consoleSharedFolderStepIgnore, Sessions.consoleSharedFolderStepCommit)
        assertEquals(steps.map { en.t(it) }, c.confirmSteps)
        assertSays(Sessions.consoleSharedFolderAfter, c.CONFIRM_AFTER)
        (steps + Sessions.consoleSharedFolderAfter).forEach { assertDraws(outputs, "SessionOutputs.tsx", "'$it'") }
    }

    @Test fun theToastsAreTheWebs() {
        assertDraws(view, "WorkspaceView.tsx", "t('${Sessions.consoleSharedFolderGitQueued}')")
        assertDraws(view, "WorkspaceView.tsx", "t('${Sessions.consoleSharedFolderGitFailed}')")
        assertDraws(view, "WorkspaceView.tsx", "t(on ? '${Sessions.consoleSharedFolderOnFailed}' : '${Sessions.consoleSharedFolderOffFailed}')")
        assertSays(Sessions.consoleSharedFolderGitQueued, c.GIT_QUEUED)
        assertSays(Sessions.consoleSharedFolderGitFailed, c.GIT_FAILED)
        assertSays(Sessions.consoleSharedFolderOffFailed, c.OFF_FAILED)
        assertSays(Sessions.consoleSharedFolderOnFailed, c.ON_FAILED)
        assertDraws(view, "WorkspaceView.tsx",
            "? t('${Sessions.consoleSharedFolderIsolationOff}', { workspace: ws.name }) : t('${Sessions.consoleSharedFolderIsolationOffHere}')")
        assertSays(Sessions.consoleSharedFolderIsolationOff, c.isolationOff("notes"), mapOf("workspace" to "notes"))
        assertSays(Sessions.consoleSharedFolderIsolationOffHere, c.isolationOff(null))
        assertDraws(view, "WorkspaceView.tsx", "detail: t('${Sessions.consoleSharedFolderIsolationOffDetail}')")
        assertDraws(view, "WorkspaceView.tsx", "ariaLabel: t('${Sessions.consoleSharedFolderUndoLabel}')")
        assertSays(Sessions.consoleSharedFolderIsolationOffDetail, c.ISOLATION_OFF_DETAIL)
        assertSays(Sessions.consoleSharedFolderUndoLabel, c.UNDO)
    }
}
