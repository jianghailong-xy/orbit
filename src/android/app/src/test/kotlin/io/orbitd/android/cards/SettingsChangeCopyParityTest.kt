package io.orbitd.android.cards

import io.orbitd.android.core.cards.SettingsChangeCopy
import io.orbitd.android.core.cards.SettingsFromConversation
import io.orbitd.android.core.i18n.OrbitL10n
import io.orbitd.android.core.i18n.UiLanguage
import io.orbitd.android.core.i18n.generated.Sessions
import io.orbitd.android.core.i18n.generated.Settings
import io.orbitd.android.core.translation.Translation
import java.io.File
import kotlinx.serialization.json.JsonPrimitive
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertNotEquals
import org.junit.Assert.assertTrue
import org.junit.Test

/** Settings from a conversation says on Android what the web and OrbitKit say (docs/settings-from-conversation-design.md §8): all three
 * read the same catalog keys, the English is what it was, and Simplified Chinese has words of its own. */
class SettingsChangeCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    private fun read(path: String) = File(root, path).also { assertTrue("$path is gone", it.isFile) }.readText()

    private val web = read("src/web/src/lib/settingsChange.ts")
    private val card = read("src/web/src/components/SettingsChangeCard.tsx")
    /** The Optimize For picks are named beside the setting itself on Apple (`OptimizeFor.label`). */
    private val swift = read("src/macos/OrbitKit/Sources/OrbitKit/App/SettingsFromConversation.swift") +
        read("src/macos/OrbitKit/Sources/OrbitKit/Models/Preferences.swift")
    private val kotlin = read("src/android/core/src/main/kotlin/io/orbitd/android/core/cards/SettingsChange.kt")
    private val en = OrbitL10n(UiLanguage.EN)
    private val zh = OrbitL10n(UiLanguage.ZH_HANS)

    private fun assertShared(namespace: String, keys: List<String>) {
        val constants = namespace.replaceFirstChar { it.uppercase() }
        for (key in keys) {
            assertTrue("settingsChange.ts missing $namespace.$key", web.contains("'$namespace.$key'"))
            assertTrue("SettingsFromConversation.swift missing $constants.$key", Regex("$constants\\.$key\\b").containsMatchIn(swift))
            assertTrue("SettingsChange.kt missing $constants.$key", Regex("$constants\\.$key\\b").containsMatchIn(kotlin))
        }
    }

    @Test fun theCardAndItsFoldedLinesReadTheWebsAndOrbitKitsKeys() {
        assertShared("sessions", listOf("approvalSettingsHeading", "approvalSettingsNewSessionsOnly", "approvalSettingsAgentSays", "approvalSettingsFoot",
            "approvalSaveChanges", "approvalChatEmoji", "approvalSettingsDeclinePlaceholder", "ownerRequestDecline", "ownerRequestKeepIt",
            "approvalSettingsChanged", "approvalSettingsUndone", "ownerRequestDeclined", "approvalSettingsStale", "approvalSettingsOpen",
            "approvalSettingsTurnedOn", "approvalSettingsTurnedOff", "approvalSettingsSetFrom", "approvalSettingsAConversation", "approvalSettingsUntitled",
            "approvalSettingsEngineDefault", "approvalSettingsDefault", "approvalSettingsDefaultModels", "approvalSettingsDefaultEffort",
            "approvalSettingsLivenessWindow"))
        assertShared("common", listOf("undo", "on", "off", "none"))
        assertShared("settings", listOf("title", "sectionNewSessions", "sectionTranslation", "sectionOrchestration", "updates", "system", "light", "dark",
            "optimizeCost", "optimizeBalance", "optimizeIntelligence", "feishuGroupModeDefault", "feishuGroupModePlan", "feishuGroupModeAcceptEdits",
            "feishuGroupModeAuto", "feishuGroupModeDontAsk", "feishuGroupModeBypass", "providersDefaultModel"))
    }

    @Test fun theCardAndItsFoldedLinesSayWhatTheyDidAndHaveChineseOfTheirOwn() {
        assertEquals("⚙️ Confirm: change 2 settings?", SettingsChangeCopy.heading(2))
        assertEquals("✓ Changed 1 setting", SettingsChangeCopy.changed(1))
        assertEquals("The agent says: why", SettingsChangeCopy.agentSays("why"))
        assertEquals("Save changes", SettingsChangeCopy.save)
        assertEquals("💬 Chat about this", SettingsChangeCopy.chat)
        assertEquals("Only these change. You can change them back in Settings.", SettingsChangeCopy.foot)
        assertEquals("This setting changed since it was proposed.", SettingsChangeCopy.stale)
        assertEquals("Open in Settings", SettingsChangeCopy.openInSettings)
        assertEquals(zh.t(Sessions.approvalSettingsHeading, mapOf("count" to 2)), SettingsChangeCopy.heading(2, zh))
        assertNotEquals(SettingsChangeCopy.heading(2, en), SettingsChangeCopy.heading(2, zh))
        assertNotEquals(SettingsChangeCopy.changed(1, en), SettingsChangeCopy.changed(1, zh))
        assertNotEquals(SettingsFromConversation.valueLabel("recaps", JsonPrimitive(true), en), SettingsFromConversation.valueLabel("recaps", JsonPrimitive(true), zh))
        assertEquals(zh.t(Settings.feishuGroupModePlan), SettingsFromConversation.valueLabel("defaultPermissionMode", JsonPrimitive("plan"), zh))
        // What the server keeps with a stale refusal is the English line, whatever the owner reads.
        assertTrue(read("src/android/app/src/main/kotlin/io/orbitd/android/cards/SettingsChangeViews.kt").contains("decline(SettingsChangeCopy.stale)"))
    }

    @Test fun theStaleFoldAndTheTwoButtonsAreTheWebCards() {
        for (part in listOf("decline.mutate(SETTINGS_CHANGE_COPY.stale)", "=== 'SETTINGS_STALE'", "{COPY.stale}", "{COPY.save}", "{COPY.chat}"))
            assertTrue("SettingsChangeCard.tsx no longer says $part", card.contains(part))
        val drawn = card.replace(Regex("(?s)/\\*.*?\\*/"), " ")
        assertFalse("the web card grew an Always allow; the Android card has none", drawn.contains("Always allow") || drawn.contains("approvalAlwaysAllow"))
    }

    private fun stripComments(source: String): String = source
        .replace(Regex("/\\*.*?\\*/", RegexOption.DOT_MATCHES_ALL), " ")
        .replace(Regex("//[^\\n]*"), "")

    /** Parses `SETTING_TIER_KEYS` and `SETTING_ROWS` directly from `src/shared/src/settingsTiers.ts` so every tiered key is checked
     *  without hardcoded lists. */
    private data class SharedSettingRow(val key: String, val indexKey: String?, val inlineTitle: String?, val hasRow: Boolean)

    private fun parseSettingsTiers(): Pair<List<String>, Map<String, SharedSettingRow>> {
        val clean = stripComments(read("src/shared/src/settingsTiers.ts"))
        val tierBlock = Regex("SETTING_TIER_KEYS\\s*=\\s*\\{(.*?)\\}\\s*as const", RegexOption.DOT_MATCHES_ALL)
            .find(clean)?.groupValues?.get(1) ?: error("SETTING_TIER_KEYS block not found")
        val tierKeys = Regex("'([A-Za-z0-9_]+)'").findAll(tierBlock).map { it.groupValues[1] }.toList()
        assertTrue("SETTING_TIER_KEYS parsed empty", tierKeys.isNotEmpty())

        val rowsBlock = Regex("SETTING_ROWS[^=]*=\\s*\\{(.*?)\\};", RegexOption.DOT_MATCHES_ALL)
            .find(clean)?.groupValues?.get(1) ?: error("SETTING_ROWS block not found")
        val rows = linkedMapOf<String, SharedSettingRow>()
        Regex("([A-Za-z0-9_]+)\\s*:\\s*row\\(PERSONAL_SETTINGS\\.([A-Za-z0-9_]+)\\)").findAll(rowsBlock).forEach { m ->
            val key = m.groupValues[1]
            rows[key] = SharedSettingRow(key, indexKey = m.groupValues[2], inlineTitle = null, hasRow = true)
        }
        Regex("([A-Za-z0-9_]+)\\s*:\\s*\\{\\s*title:\\s*'([^']+)'\\s*,\\s*path:\\s*(null|'[^']+')\\s*,\\s*anchor:\\s*(null|'[^']+')\\s*\\}")
            .findAll(rowsBlock).forEach { m ->
                val key = m.groupValues[1]
                val path = m.groupValues[3]
                rows[key] = SharedSettingRow(key, indexKey = null, inlineTitle = m.groupValues[2], hasRow = path != "null")
            }
        return tierKeys to rows
    }

    @Test fun everyRowTitleAndPageIsTheWebs() {
        val index = read("src/shared/src/settingsIndex.ts")
        val pages = read("src/web/src/pages/settings/settingsIndex.ts")
        val (tierKeys, sharedRows) = parseSettingsTiers()
        assertEquals("every SETTING_TIER_KEYS entry must appear in SETTING_ROWS", tierKeys.toSet(), sharedRows.keys)

        val rowKeys = sharedRows.values.filter { it.hasRow }.map { it.key }
        val rowlessKeys = sharedRows.values.filter { !it.hasRow }.map { it.key }
        assertTrue("expected both rows and rowless keys", rowKeys.isNotEmpty() && rowlessKeys.isNotEmpty())

        for (key in rowKeys) {
            val shared = sharedRows.getValue(key)
            val place = SettingsFromConversation.place(key)
            assertTrue("missing SettingsFromConversation.rows entry for $key", place != null)
            place!!
            assertTrue("settingsIndex.ts no longer titles $key ${place.titleKey}", index.contains("titleKey: '${place.titleKey}'"))
            assertTrue("pages/settingsIndex.ts has no page ${place.webPageKey}", pages.contains("labelKey: '${place.webPageKey}'"))
            val sectionKey = shared.indexKey ?: key
            place.sectionKey?.let { section ->
                assertTrue("settingsChange.ts no longer files $key under $section", web.contains("$sectionKey: '$section'"))
            }
            assertNotEquals(SettingsFromConversation.title(key, en), SettingsFromConversation.title(key, zh))
            assertNotEquals(SettingsFromConversation.pathLabel(place, en), SettingsFromConversation.pathLabel(place, zh))
            if (place.page == SettingsFromConversation.MODEL_ROUTING_PAGE) {
                assertEquals("Model routing", place.webPage)
                assertTrue(
                    "pages/settingsIndex.ts MODEL_ROUTING_PAGE drifted",
                    pages.contains("MODEL_ROUTING_PAGE = { path: '/settings/providers/routing', label: '${place.webPage}', labelKey: '${place.webPageKey}' }"),
                )
                assertTrue(
                    "settingsIndex.ts no longer lists $sectionKey under Model routing",
                    index.contains("'$sectionKey',\n    '/settings/providers/routing',\n    '${place.title}'") ||
                        index.contains("'$sectionKey', '/settings/providers/routing', '${place.title}'"),
                )
                assertEquals(null, place.sectionKey)
                assertEquals("Settings › Model routing", SettingsFromConversation.pathLabel(place))
            }
        }
        for (key in rowlessKeys) {
            val shared = sharedRows.getValue(key)
            assertEquals("$key must be rowless in SettingsFromConversation", null, SettingsFromConversation.place(key))
            val title = SettingsFromConversation.title(key)
            assertTrue("missing SettingsFromConversation.rowless title for $key", title != key)
            shared.inlineTitle?.let { assertEquals("rowless title mismatch for $key", it, title) }
            assertNotEquals(title, SettingsFromConversation.title(key, zh))
        }
        // Settings → Sandboxes (docs/sandbox-design.md §9): has its own page on web, iOS, and Android.
        assertEquals(SettingsFromConversation.SANDBOXES_PAGE, SettingsFromConversation.place("sandboxesEnabled")!!.page)
        assertEquals("Settings › Sandboxes", SettingsFromConversation.pathLabel("sandboxesEnabled"))
        // A language is named as the pickers name it, in either language.
        for ((code, name) in Translation.LANGUAGES) {
            assertEquals(name, SettingsFromConversation.valueLabel("translationLanguage", JsonPrimitive(code)))
            assertEquals(Translation.name(code, zh), SettingsFromConversation.valueLabel("translationLanguage", JsonPrimitive(code), zh))
        }
    }
}
