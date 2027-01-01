package io.orbitd.android.tasks

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Common
import io.orbitd.android.core.i18n.generated.Projects
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.taskprojects.SharePanelCopy
import io.orbitd.android.taskprojects.ShareRootKind
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import kotlinx.serialization.json.add
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import kotlinx.serialization.json.putJsonArray

/** Every word the Android Tasks pages share with iOS is drawn from the same catalog key: two clients naming one thing
 * differently is how a reader decides one of them is wrong. Each key a Tasks words class reads must be read by the
 * OrbitKit/OrbitApp sources too (`OrbitL10n.<Namespace>.<key>`), unless it is one of the few sentences only a phone
 * with this device's refusals says; and each words class says its key's English and Simplified Chinese, byte for byte. */
class TaskCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    private fun tree(vararg dirs: String, ext: String) = dirs.flatMap { dir ->
        File(root, dir).walkTopDown().filter { it.isFile && it.extension == ext && "Generated" !in it.path && "/generated/" !in it.path }.toList()
    }.joinToString("\n") { it.readText() }
    private val swift by lazy { tree("src/macos/OrbitKit/Sources", "src/macos/OrbitApp/Sources", "src/ios", ext = "swift") }
    private val android = "src/android/app/src/main/kotlin/io/orbitd/android/tasks/"
    private val keyUse = Regex("""\b(Projects|Common|Sessions|Settings)\.([a-z]\w+)""")

    /** What only Android says: its own device refusals and offline line, which iOS words its own way, and the
     * Follow sheet's condition sentence, which OrbitKit reads off the Watches projection. */
    private val androidOnly = setOf(
        "Projects.taskWriteBusy", "Projects.taskWriteNotAccepted", "Projects.taskWriteUncertain", "Projects.taskWriteRefused",
        "Projects.taskConfirmInCard", "Projects.listConsoleMissing", "Projects.taskOfflineNote",
        "Projects.taskFollowFinishes", "Projects.taskFollowFails", "Projects.taskFollowIsDone", "Projects.taskFollowUnknown",
        "Projects.taskFollowAnd", "Projects.taskFollowOr",
        // Android's own screens and phrasings: the task page's load failure and Refresh, the date/time picker's
        // labels, the comment box's lower-case "the agent" (iOS words the whole placeholder), the Follow sheet's
        // "Notify you" option, and the one "own sign-in" Android writes for OpenCode and Pi alike.
        "Projects.taskLoadFailedTitle", "Projects.taskUnavailable", "Projects.taskNoPermission", "Settings.refresh",
        "Projects.taskPickDate", "Projects.taskPickTime", "Projects.taskTheAgentLower", "Projects.watchActionNotify",
        "Projects.taskOwnSignIn",
    )

    private fun keys(file: String) = keyUse.findAll(File(root, android + file).readText()).map { "${it.groupValues[1]}.${it.groupValues[2]}" }.toSet()
    private fun catalogKey(use: String) = use.substringBefore('.').replaceFirstChar { it.lowercase() } + "." + use.substringAfter('.')

    @Test fun everyKeyTheTaskWordsReadIsTheIphones() {
        for (file in listOf("TaskLogic.kt", "TaskRunCard.kt", "TaskDetailAgentFirst.kt", "TaskAccountHold.kt", "TaskDetail.kt",
            "TaskBrowser.kt", "TaskEditor.kt", "TaskViews.kt")) {
            val used = keys(file)
            assertTrue("$file reads no catalog key", used.isNotEmpty())
            val missing = (used - androidOnly).filter { !swift.contains("OrbitL10n.$it") }
            assertTrue("$file reads keys the iOS sources never read: $missing", missing.isEmpty())
        }
    }

    /** `val word get() = t(Projects.key)` in a words class: the property, and the key it says. */
    private fun plainWords(file: String, owner: String): Map<String, String> {
        val source = File(root, android + file).readText()
        val start = source.indexOf("open class $owner(")
        assertTrue("$owner was not found in $file", start >= 0)
        val body = source.substring(start, source.indexOf("\n}\n", start))
        return Regex("""^\s+val (\w+) get\(\) = (?:l10n\.)?t\((\w+\.\w+)\)$""", RegexOption.MULTILINE).findAll(body)
            .associate { it.groupValues[1] to catalogKey(it.groupValues[2]) }
    }

    private fun read(owner: Any, property: String): Any? {
        val name = if (property.startsWith("is") && property.getOrNull(2)?.isUpperCase() == true) property else "get" + property.replaceFirstChar { it.uppercase() }
        return owner.javaClass.getMethod(name).invoke(owner)
    }

    private fun assertWords(file: String, owner: String, english: Any, make: (OrbitL10n) -> Any) {
        val words = plainWords(file, owner)
        assertTrue("$owner says no plain word", words.size >= 3)
        for (language in listOf(UiLanguage.EN, UiLanguage.ZH_HANS)) {
            val l10n = OrbitL10n(language)
            val instance = make(l10n)
            words.forEach { (property, key) -> assertEquals("$owner.$property in $language", l10n.t(key), read(instance, property)) }
        }
        val chinese = make(OrbitL10n(UiLanguage.ZH_HANS))
        words.keys.forEach { property -> assertEquals("the English set's $property", read(make(OrbitL10n(UiLanguage.EN)), property), read(english, property)) }
        assertTrue("$owner's Chinese words are its English ones", words.keys.any { read(chinese, it) != read(english, it) })
    }

    @Test fun listWords() = assertWords("TaskLogic.kt", "TaskListWords", TaskListCopy) { TaskListWords(it) }
    @Test fun detailWords() = assertWords("TaskLogic.kt", "TaskDetailWords", TaskDetailCopy) { TaskDetailWords(it) }
    @Test fun reopenWords() = assertWords("TaskLogic.kt", "TaskReopenWords", TaskReopenCopy) { TaskReopenWords(it) }
    @Test fun judgmentWords() = assertWords("TaskLogic.kt", "TaskJudgmentWords", TaskJudgmentCopy) { TaskJudgmentWords(it) }
    @Test fun ownerConfirmationWords() = assertWords("TaskLogic.kt", "OwnerConfirmationWords", OwnerConfirmationCopy) { OwnerConfirmationWords(it) }
    @Test fun runCardWords() = assertWords("TaskRunCard.kt", "TaskRunCardWords", TaskRunCardCopy) { TaskRunCardWords(it) }

    /** The sentences built from parts read whole in either language. */
    @Test fun sentencesInEitherLanguage() {
        val zh = OrbitL10n(UiLanguage.ZH_HANS)
        assertEquals("Not proven", TaskDetailCopy.notProven)
        assertEquals(zh.t(Projects.taskNotProven), TaskDetailWords(zh).notProven)
        assertEquals("Held · Cursor can't run", TaskAccountHold.lineText(buildJsonObject { put("reason", "Cursor can't run") }))
        assertEquals(zh.t(Projects.taskHoldLine, mapOf("reason" to "x")), TaskAccountHold.lineText(buildJsonObject { put("reason", "x") }, l10n = zh))
        val either = buildJsonObject { put("kind", "ANY_OF"); putJsonArray("operands") { add(TaskFollow.conditions[0]); add(TaskFollow.conditions[3]) } }
        assertEquals("The task finishes, or the task fails", TaskFollow.condition(either))
        assertEquals(zh.t(Projects.taskFollowOr, mapOf("left" to zh.t(Projects.taskFollowFinishes), "right" to zh.t(Projects.taskFollowFails))),
            TaskFollow.condition(either, zh))
        assertEquals("1 hour", TaskFollow.deadlineTitle(3600)); assertEquals("30 days", TaskFollow.deadlineTitle(2_592_000))
        assertEquals(zh.t(Projects.watchTtlDays, mapOf("count" to 30)), TaskFollow.deadlineTitle(2_592_000, zh))
        assertTrue("an untitled task reads in Chinese", TaskDetailWords(zh).untitledTask != TaskDetailCopy.untitledTask)
    }

    @Test fun shareWords() {
        val swiftSource = File(root, "src/macos/OrbitKit/Sources/OrbitKit/App/SharePanel.swift").readText()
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
            assertEquals(l10n.t(Settings.shareTitleAsk), SharePanelCopy.title(ShareRootKind.ASK, l10n))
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
}
