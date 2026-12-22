package io.orbitd.android.cards

import io.orbitd.android.core.cards.SettingsChangeCopy
import io.orbitd.android.core.cards.SettingsFromConversation
import io.orbitd.android.core.translation.Translation
import java.io.File
import org.junit.Assert.assertEquals
import org.junit.Assert.assertFalse
import org.junit.Assert.assertTrue
import org.junit.Test

/** Settings from a conversation says on Android what the web and OrbitKit say (docs/settings-from-conversation-design.md §8): every
 * Android string is looked up in the web source and in `SettingsFromConversation.swift` it came from. A missing counterpart is a
 * failure, never a skip (SettingsFromConversationCopyParityTests' rule). */
class SettingsChangeCopyParityTest {
    private val root = generateSequence(File(System.getProperty("user.dir"))) { it.parentFile }
        .first { File(it, "src/macos/OrbitKit/Sources/OrbitKit").isDirectory }
    private fun read(path: String) = File(root, path).also { assertTrue("$path is gone", it.isFile) }.readText().replace(Regex("\\s+"), " ")

    private val copyFile = "src/web/src/lib/settingsChange.ts"
    private val web = read(copyFile)
    private val cardFile = "src/web/src/components/SettingsChangeCard.tsx"
    private val card = read(cardFile)
    private val swiftFile = "src/macos/OrbitKit/Sources/OrbitKit/App/SettingsFromConversation.swift"
    private val swift = read(swiftFile)

    private fun assertSays(source: String, file: String, literal: String) = assertTrue("$file no longer says $literal", source.contains(literal))

    @Test fun theCardAndItsFoldedLinesSayWhatTheWebAndOrbitKitSay() {
        assertSays(web, copyFile, "heading: (count: number) => `⚙️ Confirm: change \${count} setting\${count === 1 ? '' : 's'}?`")
        assertSays(web, copyFile, "changed: (count: number) => `✓ Changed \${count} setting\${count === 1 ? '' : 's'}`")
        assertSays(web, copyFile, "agentSays: (why: string) => `The agent says: \${why}`")
        for ((key, native) in mapOf(
            "newSessionsOnly" to SettingsChangeCopy.newSessionsOnly, "foot" to SettingsChangeCopy.foot, "save" to SettingsChangeCopy.save,
            "chat" to SettingsChangeCopy.chat, "declinePlaceholder" to SettingsChangeCopy.declinePlaceholder,
            "decline" to SettingsChangeCopy.decline, "keep" to SettingsChangeCopy.keep, "undo" to SettingsChangeCopy.undo,
            "undone" to SettingsChangeCopy.undone, "declined" to SettingsChangeCopy.declined, "stale" to SettingsChangeCopy.stale,
            "openInSettings" to SettingsChangeCopy.openInSettings, "turnedOn" to SettingsChangeCopy.turnedOn,
            "turnedOff" to SettingsChangeCopy.turnedOff, "setFrom" to SettingsChangeCopy.setFrom, "aConversation" to SettingsChangeCopy.aConversation,
        )) {
            assertSays(web, copyFile, "$key: '$native'")
            assertSays(swift, swiftFile, "static let $key = \"$native\"")
        }
        assertSays(read("src/web/src/components/settings/SettingChangedLine.tsx"), "SettingChangedLine.tsx", "'${SettingsChangeCopy.untitledConversation}'")
        assertSays(swift, swiftFile, "static let untitledConversation = \"${SettingsChangeCopy.untitledConversation}\"")
        assertSays(swift, swiftFile, "\"⚙️ Confirm: change \\(count) setting\\(count == 1 ? \"\" : \"s\")?\"")
        assertEquals("⚙️ Confirm: change 2 settings?", SettingsChangeCopy.heading(2))
        assertEquals("✓ Changed 1 setting", SettingsChangeCopy.changed(1))
        assertEquals("The agent says: why", SettingsChangeCopy.agentSays("why"))
    }

    @Test fun theStaleFoldAndTheTwoButtonsAreTheWebCards() {
        assertSays(card, cardFile, "{COPY.stale}")
        assertSays(card, cardFile, "decline.mutate(COPY.stale)")
        assertSays(card, cardFile, "=== 'SETTINGS_STALE'")
        assertSays(card, cardFile, "{COPY.save}")
        assertSays(card, cardFile, "{COPY.chat}")
        val drawn = card.replace(Regex("/\\*.*?\\*/"), " ")
        assertFalse("the web card grew an Always allow; the Android card has none", drawn.contains("Always allow"))
    }

    private fun readRaw(path: String) = File(root, path).also { assertTrue("$path is gone", it.isFile) }.readText()

    private fun stripComments(source: String): String = source
        .replace(Regex("/\\*.*?\\*/", RegexOption.DOT_MATCHES_ALL), " ")
        .replace(Regex("//[^\\n]*"), "")

    /** Parses `SETTING_TIER_KEYS` and `SETTING_ROWS` directly from `src/shared/src/settingsTiers.ts` so every tiered key is checked
     *  without hardcoded lists. */
    private data class SharedSettingRow(val key: String, val indexKey: String?, val inlineTitle: String?, val hasRow: Boolean)

    private fun parseSettingsTiers(): Pair<List<String>, Map<String, SharedSettingRow>> {
        val clean = stripComments(readRaw("src/shared/src/settingsTiers.ts"))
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

    @Test fun everyRowTitlePageSectionAndValueNameIsTheWebs() {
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
            assertSays(index, "settingsIndex.ts", "'${place.title}'")
            assertSays(pages, "pages/settingsIndex.ts", "label: '${place.webPage}'")
            val sectionKey = shared.indexKey ?: key
            place.section?.let { assertSays(web, copyFile, "$sectionKey: '$it'") }
            if (place.page == SettingsFromConversation.MODEL_ROUTING_PAGE) {
                assertEquals("Model routing", place.webPage)
                assertSays(pages, "pages/settingsIndex.ts", "MODEL_ROUTING_PAGE = { path: '/settings/providers/routing', label: '${place.webPage}' }")
                assertSays(index, "settingsIndex.ts", "'$sectionKey', '/settings/providers/routing', '${place.title}'")
                assertEquals(null, place.section)
                assertEquals("Settings › Model routing", SettingsFromConversation.pathLabel(place))
            }
        }
        for (key in rowlessKeys) {
            val shared = sharedRows.getValue(key)
            assertEquals("$key must be rowless in SettingsFromConversation", null, SettingsFromConversation.place(key))
            val title = SettingsFromConversation.title(key)
            assertTrue("missing SettingsFromConversation.rowless title for $key", title != key)
            shared.inlineTitle?.let { assertEquals("rowless title mismatch for $key", it, title) }
        }
        // Settings → Sandboxes (docs/sandbox-design.md §9): has its own page on web, iOS, and Android.
        val sandboxesPlace = SettingsFromConversation.place("sandboxesEnabled")!!
        assertEquals(SettingsFromConversation.SANDBOXES_PAGE, sandboxesPlace.page)
        assertEquals("Sandboxes", sandboxesPlace.webPage)
        assertEquals("Settings › Sandboxes", SettingsFromConversation.pathLabel(sandboxesPlace))
        assertSays(index, "settingsIndex.ts", "'sandboxesEnabled', '/settings/sandboxes', '${sandboxesPlace.title}'")
        for (literal in listOf("system: 'System'", "light: 'Light'", "dark: 'Dark'", "cost: 'Cost'", "balance: 'Balance'", "intelligence: 'Intelligence'",
            "'Engine default'", "'None'", "'Default'", "'On'", "'Off'")) assertSays(web, copyFile, literal)
        val languages = read("src/shared/src/translation.ts")
        Translation.LANGUAGES.forEach { (_, name) -> assertSays(languages, "translation.ts", "'$name'") }
        val modes = read("src/web/src/lib/workspaceDefaults.ts")
        for (label in listOf("Default", "Accept Edits", "Plan", "Auto", "Don't Ask", "Bypass")) {
            val quoted = if (label.contains("'")) "\"$label\"" else "'$label'"
            assertSays(modes, "workspaceDefaults.ts", "label: $quoted")
        }
    }
}
