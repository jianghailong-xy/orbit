package io.orbitd.android.management

import io.orbitd.android.taskprojects.SharePanelCopy
import kotlinx.serialization.json.JsonObject
import kotlinx.serialization.json.buildJsonObject
import kotlinx.serialization.json.put
import org.junit.Assert.assertEquals
import org.junit.Assert.assertTrue
import org.junit.Test
import java.io.File

/** Settings → Access tokens, a DeepSeek key's balance, sign out and a wiki's Share say what iOS says, byte for byte: every
 * String constant (and every tab's words) appears as a literal in the Swift source it was ported from. The one difference is the
 * coordinator's, on A13-16: iOS opens the top-up page "in Safari", Android "in your browser". The routing switches follow the web's
 * Model routing page. */
class SettingsCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    private fun swift(vararg files: String) = files.joinToString("\n") { File(root, "src/macos/OrbitKit/Sources/OrbitKit/App/$it").readText() }
        .replace(Regex("\"\\s*\\+\\s*\""), "")

    private fun constants(holder: Any): Map<String, String> = holder.javaClass.declaredFields.mapNotNull { field ->
        field.isAccessible = true
        (runCatching { field.get(holder) }.getOrNull() as? String)?.let { field.name to it }
    }.toMap()

    private fun missing(words: Map<String, String>, source: String) = words.filterValues { !source.contains("\"$it\"") }

    @Test fun accessTokenWordsAreIosOwn() {
        val source = swift("AccessTokensList.swift", "SettingsHome.swift")
        val words = constants(AccessTokens) + AccessTokens.Tab.entries.flatMap { listOf("${it.name}.label" to it.label, "${it.name}.empty" to it.empty) }
        assertTrue("AccessTokens holds no words", words.size >= 12)
        assertEquals("AccessTokens strings not in AccessTokensList.swift", emptyMap<String, String>(), missing(words, source))
    }

    @Test fun signOutSaysWhatIosSays() {
        val source = swift("SettingsHome.swift")
        assertTrue("\"$SETTINGS_SIGN_OUT_TITLE\" is not in SettingsHome.swift", source.contains("\"$SETTINGS_SIGN_OUT_TITLE\""))
    }

    @Test fun deleteAccountSaysWhatIosSays() {
        val source = swift("SettingsHome.swift")
        val words = constants(DeleteAccountCopy)
        assertEquals(6, words.size)
        assertEquals("DeleteAccountCopy strings not in SettingsHome.swift", emptyMap<String, String>(), missing(words, source))
    }

    /** Route by tier and Optimize For are on the web's Model routing page (ModelRoutingPage.tsx), their titles and one-line words
     * in the shared settings index it draws them from: each Android word is a literal there. */
    @Test fun theRoutingSwitchesSayWhatTheWebsModelRoutingPageSays() {
        val page = File(root, "src/web/src/pages/settings/ModelRoutingPage.tsx").readText()
        val index = File(root, "src/shared/src/settingsIndex.ts").readText()
        listOf(SMART_MODEL_SELECTION, OPTIMIZE_FOR).forEach {
            assertTrue("aria-label=\"$it\" is not in ModelRoutingPage.tsx", page.contains("aria-label=\"$it\""))
            assertTrue("'$it' is not in settingsIndex.ts", index.contains("'$it'"))
        }
        assertTrue("the Route by tier hint is not in ModelRoutingPage.tsx", page.contains("full: \"$SMART_MODEL_SELECTION_HINT\""))
        assertTrue("the Optimize For line is not in settingsIndex.ts", index.contains("'$OPTIMIZE_FOR_DETAIL'"))
        listOf("Cost", "Balance", "Intelligence").forEach { assertTrue(page.contains("label: '$it'")) }
        assertEquals(listOf("Cost", "Balance", "Intelligence"), OPTIMIZE_FOR_VALUES.map { v -> v.replaceFirstChar { it.uppercase() } })
    }

    /** The list's groups and rows, and the General page — each setting's name and the hint that is its footer — say what iOS's do
     * (SettingsHome, SessionSettings), and iOS is held to the web's own Settings nav and page by `SettingsCopyParityTests` (OrbitKit). */
    @Test fun theListAndTheGeneralPageSayWhatIosSays() {
        val source = swift("SettingsHome.swift")
        val compact = source.replace(Regex(" +"), " ")
        assertTrue("iOS heads Personal", compact.contains("case .personal: return \"$SETTINGS_PERSONAL\""))
        assertTrue("iOS heads Resources", compact.contains("case .resources: return \"$SETTINGS_RESOURCES\""))
        assertTrue("iOS heads Machines, not Providers", compact.contains("case .machines: return MachinesAndModels.machines") && compact.contains("case .providers: return nil"))
        assertTrue("iOS heads Workspaces", compact.contains("case .workspaces: return \"$SETTINGS_WORKSPACES\""))
        assertTrue("iOS lists the machines themselves in the Machines group", compact.contains("case .machines: return []"))
        assertTrue("iOS lists the workspaces themselves in the Workspaces group", compact.contains("case .workspaces: return []"))
        assertTrue("iOS's Personal rows", compact.contains("case .personal: return [.general, .notifications, .appearance, .profile, .sharedLinks, .accessTokens]"))
        assertTrue("iOS's Resources rows", compact.contains("case .resources: return [.storage, .sandboxes]"))
        listOf(GENERAL, SETTINGS_PROFILE, SETTINGS_PROVIDERS, SETTINGS_WORKSPACES, SETTINGS_OPEN_WORKSPACE, "1 needs you", DEFAULT_PERMISSION_HINT, SESSION_ORCHESTRATION_HINT,
            SUGGESTED_REPLIES, SUGGESTED_REPLIES_HINT).forEach {
            assertTrue("\"$it\" is not in SettingsHome.swift", source.contains("\"$it\""))
        }
    }

    /** The session recaps switch says what iOS says, and iOS is held to the web's own Settings page by `SettingsCopyParityTests`
     * (OrbitKit), so all three clients put the same words on this row. */
    @Test fun theSessionRecapsSwitchSaysWhatIosSays() {
        val source = swift("SettingsHome.swift")
        listOf(SESSION_RECAPS, SESSION_RECAPS_HINT).forEach {
            assertTrue("\"$it\" is not in SettingsHome.swift", source.contains("\"$it\""))
        }
    }

    @Test fun deepSeekBalanceWordsAreIosOwnButTheBrowser() {
        val source = swift("DeepSeekBalance.swift", "ProvidersOverview.swift")
        val words = constants(DeepSeekBalance)
        assertTrue("DeepSeekBalance holds no words", words.size >= 25)
        assertEquals("DeepSeekBalance strings not in DeepSeekBalance.swift", mapOf("OPENS_IN_BROWSER" to DeepSeekBalance.OPENS_IN_BROWSER),
            missing(words, source))
        // The platform's difference, and only that: iOS's sentence with Safari, Android's with the browser.
        assertTrue(source.contains("\"Opens platform.deepseek.com/top_up in Safari.\""))
        assertEquals("Opens platform.deepseek.com/top_up in your browser.", DeepSeekBalance.OPENS_IN_BROWSER)
    }

    /** A wiki's Share panel, its row in Shared links and the Wiki bar's globe say what iOS says (2ba6765d9): each word a literal
     * in the Swift it was ported from, Footnotes' detail put together as iOS puts it, and its counts' nouns. */
    @Test fun aWikisShareWordsAreIosOwn() {
        val panel = swift("SharePanel.swift")
        val list = swift("SharedLinksList.swift")
        val layers = ShareCopy.layers("WIKI", JsonObject(emptyMap()), buildJsonObject { put("documents", 2); put("footnotes", 2) })
        listOf(layers[0].name, layers[0].detail, layers[1].name, ShareCopy.footnotesDetail, ShareCopy.conversationsRisk,
            ShareCopy.title("WIKI"), SharePanelCopy.share, SharePanelCopy.liveLink).forEach {
            assertTrue("\"$it\" is not in SharePanel.swift", panel.contains("\"$it\""))
        }
        assertTrue(panel.contains("detail: { _ in SharePanelCopy.footnotesDetail + \" \" + SharePanelCopy.conversationsRisk }"))
        assertEquals("${ShareCopy.footnotesDetail} ${ShareCopy.conversationsRisk}", layers[1].detail)
        assertTrue(panel.contains("SharePanelCopy.countOf(\$0.documents ?? 0, \"document\")"))
        assertTrue(panel.contains("SharePanelCopy.countOf(\$0.footnotes ?? 0, \"footnote\")"))
        assertEquals(listOf("2 documents", "2 footnotes"), layers.map { it.count })
        assertTrue(list.contains("case .wiki:    return \"${ShareCopy.kindWord("WIKI")}\""))
        assertTrue("a wiki's line is its kind alone", list.contains("return link.kind == .wiki ? kind : "))
    }
}
