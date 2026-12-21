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
            "approvalSettingsSubagentProviders"))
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

    @Test fun everyRowTitleAndPageIsTheWebs() {
        val index = read("src/shared/src/settingsIndex.ts")
        val tiers = read("src/shared/src/settingsTiers.ts")
        val pages = read("src/web/src/pages/settings/settingsIndex.ts")
        for (key in listOf("theme", "uiLanguage", "translationEnabled", "translationLanguage", "translationAgentLanguage", "translationBilingual",
            "notifySessionFinished", "notifyAgentMessage", "recaps", "promptSuggestions", "promptOptimizer", "acceptBetaUpdates", "modelRouting", "optimizeFor",
            "defaultPermissionMode", "enableOrchestration", "cardFreeTaskCreates", "sandboxesEnabled")) {
            val place = SettingsFromConversation.place(key)!!
            assertTrue("settingsIndex.ts no longer titles $key ${place.titleKey}", index.contains("titleKey: '${place.titleKey}'"))
            assertTrue("pages/settingsIndex.ts has no page ${place.webPageKey}", pages.contains("labelKey: '${place.webPageKey}'"))
            place.sectionKey?.let { section ->
                assertTrue("settingsChange.ts no longer files $key under $section",
                    web.contains("${if (key == "translationAgentLanguage") "agentLanguage" else key}: '$section'"))
            }
            assertNotEquals(SettingsFromConversation.title(key, en), SettingsFromConversation.title(key, zh))
            assertNotEquals(SettingsFromConversation.pathLabel(place, en), SettingsFromConversation.pathLabel(place, zh))
        }
        // The routing switches are on the web's own Model routing page, which names no section: `Settings › Model routing`.
        for (key in listOf("modelRouting", "optimizeFor")) assertEquals("Settings › Model routing", SettingsFromConversation.pathLabel(key))
        for (key in listOf("defaultModel", "defaultModels", "defaultEffort", "subagentBlockedProviders"))
            assertTrue("settingsTiers.ts no longer titles $key", tiers.contains("'${SettingsFromConversation.title(key)}'"))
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
