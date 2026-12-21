package io.orbitd.android.projects

import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Projects
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File
import java.lang.reflect.Modifier

/** The done card's follow-up words are the web's: every String constant of [DoneCopy] is a catalog key (src/shared/locales) that the
 * web's own done and start surfaces draw with `t('<key>')` — so web, Android and the native clients render one copy in every language
 * (project criterion 6). A key the catalog or the web does not have is a failure, never a skip. */
class DoneCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/web/src/lib/projectDone.ts").isFile }
    private val web = File(root, "src/web/src").walkTopDown().filter { it.isFile && (it.extension == "ts" || it.extension == "tsx") &&
        !it.name.contains(".test.") }.joinToString("\n") { it.readText() }
    private fun catalog(language: String, namespace: String) = File(root, "src/shared/locales/$language/$namespace.json").readText()
    private val words = DoneCopy::class.java.declaredFields
        .filter { Modifier.isStatic(it.modifiers) && it.type == String::class.java }
        .associate { it.isAccessible = true; it.name to it.get(null) as String }
    private val en = OrbitL10n(UiLanguage.EN)
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    @Test fun everyWordIsACatalogKeyTheWebDraws() {
        assertTrue("DoneCopy has no words", words.size > 100)
        val notKeys = words.filter { (_, key) ->
            val namespace = key.substringBefore('.', "")
            namespace.isEmpty() || listOf("en", "zh-Hans").any { !catalog(it, namespace).contains("\"${key.substringAfter('.')}\":") }
        }
        assertTrue("DoneCopy words that are not keys in both catalogs: $notKeys", notKeys.isEmpty())
        val notWebs = words.filter { (_, key) -> !web.contains("'$key'") }
        assertTrue("DoneCopy keys the web never draws: $notWebs", notWebs.isEmpty())
    }

    /** The words the cards compose from them read as the web's helpers do, in either language. */
    @Test fun composedWordsMatchTheWebsHelpers() {
        assertEquals(en.t(Projects.doneLandingRanWithoutBranch), ProjectDone.landingReasonLabel("NO_BRANCH"))
        assertEquals(en.t(Projects.doneLandingNoCodeToLand), ProjectDone.landingReasonLabel("CODELESS"))
        assertEquals(zh.t(Projects.doneLandingNoCodeToLand), ProjectDoneWords(zh).landingReasonLabel("CODELESS"))
        assertEquals("Criterion 3 is not on main", ProjectDone.checkUnlanded("3", "main"))
        assertEquals("验收标准 3 不在 main 上", ProjectDoneWords(zh).checkUnlanded("3", "main"))
        assertTrue(web.contains("'projects.doneCheckUnlanded'"))
        assertTrue(web.contains("'projects.doneCardFindingsHeading'"))
    }
}
