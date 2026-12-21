package io.orbitd.android.tasks

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.taskprojects.SharePanelCopy
import io.orbitd.android.taskprojects.ShareRootKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Every word the Android Tasks pages share with iOS is the pinned Swift source's, byte for byte:
 * two clients naming one thing differently is how a reader decides one of them is wrong. Each copy
 * object's String constants and String-valued maps must appear as a literal in the named sources. */
class TaskCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    private fun swift(vararg paths: String) = paths.joinToString("\n") { File(root, it).readText() }
        // `"a" + "b"` across lines is one literal to a reader.
        .replace(Regex("\"\\s*\\+\\s*\""), "")
    private val kit = "src/macos/OrbitKit/Sources/OrbitKit/App/"
    private val views = "src/macos/OrbitApp/Sources/OrbitApp/Views/"

    private fun strings(owner: Any): Map<String, String> = owner.javaClass.declaredFields
        .flatMap { field ->
            field.isAccessible = true
            when (val value = runCatching { field.get(owner) }.getOrNull()) {
                is String -> listOf("${field.name}" to value)
                is Map<*, *> -> value.map { (k, v) -> "${field.name}[$k]" to v.toString() }
                else -> emptyList()
            }
        }.toMap()

    private fun assertIn(owner: Any, source: String) {
        val missing = strings(owner).filterValues { !source.contains("\"$it\"") }
        assertTrue("${owner.javaClass.simpleName} strings not in the Swift source: $missing", missing.isEmpty())
    }

    @Test fun taskListWordsAreTheListsOwn() = assertIn(TaskListCopy, swift("${kit}TaskListCopy.swift", "${views}TasksView.swift", "${views}TaskListParts.swift"))
    @Test fun taskDetailWordsAreTheDetailsOwn() = assertIn(TaskDetailCopy, swift("${kit}TaskDetailPage.swift", "${kit}TaskDetailAgentFirst.swift", "${views}TasksView.swift"))
    /** The Landing section's words are `TaskLanding.swift`'s. */
    @Test fun taskLandingWords() = assertIn(TaskLandingCopy, swift("${kit}TaskLanding.swift"))
    @Test fun reopenWords() = assertIn(TaskReopenCopy, swift("${kit}TaskReopen.swift"))
    @Test fun judgmentWords() = assertIn(TaskJudgmentCopy, swift("${kit}TaskJudgment.swift"))
    @Test fun ownerConfirmationWords() = assertIn(OwnerConfirmationCopy, swift("${kit}OwnerConfirmation.swift"))
    @Test fun runHandoffWords() = assertIn(TaskRunHandoff, swift("${kit}TaskRunHandoff.swift"))
    @Test fun shareWords() {
        val swiftSource = swift("${kit}SharePanel.swift")
        for (lang in listOf(UiLanguage.EN, UiLanguage.ZH_HANS)) {
            val l10n = OrbitL10n(lang)
            assertEquals(l10n.t(Settings.shareOnlyYou), SharePanelCopy.onlyYou(l10n))
            assertEquals(l10n.t(Settings.sharedLinksCopyLinkTitle), SharePanelCopy.copyLink(l10n))
            assertEquals(l10n.t(Settings.shareMenuAction), SharePanelCopy.share(l10n))
            assertEquals(l10n.t(Settings.shareLiveLink), SharePanelCopy.liveLink(l10n))
            assertEquals(l10n.t(Settings.shareCopyAsMarkdown), SharePanelCopy.copyAsMarkdown(l10n))
            assertEquals(l10n.t(Settings.sharedLinksLinkCopied), SharePanelCopy.linkCopied(l10n))
            assertEquals(l10n.t(Settings.shareMarkdownCopied), SharePanelCopy.markdownCopied(l10n))
            assertEquals(l10n.t(Common.done), SharePanelCopy.done(l10n))
            assertEquals(l10n.t(Settings.shareTitleTask), SharePanelCopy.title(ShareRootKind.TASK, l10n))
            assertEquals(l10n.t(Settings.shareTitleProject), SharePanelCopy.title(ShareRootKind.PROJECT, l10n))
            assertEquals(l10n.t(Settings.shareTitleWiki), SharePanelCopy.title(ShareRootKind.WIKI, l10n))
        }
        for (key in listOf(
            "OrbitL10n.Settings.shareOnlyYou",
            "OrbitL10n.Settings.sharedLinksCopyLinkTitle",
            "OrbitL10n.Settings.shareMenuAction",
            "OrbitL10n.Settings.shareLiveLink",
            "OrbitL10n.Settings.shareCopyAsMarkdown",
            "OrbitL10n.Settings.sharedLinksLinkCopied",
            "OrbitL10n.Settings.shareMarkdownCopied",
            "OrbitL10n.Common.done",
            "OrbitL10n.Settings.shareTitleTask",
            "OrbitL10n.Settings.shareTitleProject",
            "OrbitL10n.Settings.shareTitleWiki",
        )) {
            assertTrue("SharePanel.swift no longer references $key", swiftSource.contains(key))
        }
    }
    @Test fun markdownWords() = assertIn(TaskMarkdown, swift("${kit}ShareMarkdown.swift"))
}
